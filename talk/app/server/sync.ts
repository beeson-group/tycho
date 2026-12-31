import { randomBytes } from 'node:crypto';
import { createReadStream, mkdirSync, openSync, readdirSync, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIPv6 } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { canEdit, formatVersion, parseVersion, type Version } from '../../src/session/protocol.ts';
import { commonOf, HEAD, KEY, knows, SYNC_PATH, VERSION, WINDOW, type AccountInfo, type Feed, type SealedChange, type SealedPart, type SyncRole, type TalkInfo } from '../../src/sync/protocol.ts';
import { bearerOf } from './auth.ts';
import type { ServerConfig } from './config.ts';
import { hashToken } from './store.ts';

const DAY = 24 * 60 * 60 * 1000;
const SIGN_IN_KEPT = 30 * DAY;
const SIGN_INS_MAX = 60;
const SIGN_INS_WITHIN = 10 * 60 * 1000;
const FIRST_LIMIT = 1_000_000_000;
const SCOPES = new Set(['read:user', 'user:email', 'read:org']);
const JSON_MAX = 16 * 1024;
const WAIT_MAX = 50_000;
const PAST_KEPT = 100;
const GITHUB_TIMEOUT = 15_000;
const ID = /^[A-Za-z0-9_-]{16,64}$/;
const SEALED = /^[A-Za-z0-9_-]{1,8192}$/;
const TOKEN = /^[A-Za-z0-9_]{1,255}$/;
const PUBLIC_KEY = /^[A-Za-z0-9_-]{87}$/;

const TABLES = `
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = FULL;
  PRAGMA checkpoint_fullfsync = ON;
  CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY, login TEXT NOT NULL, name TEXT NOT NULL, avatar_url TEXT NOT NULL, email TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, max INTEGER NOT NULL DEFAULT ${FIRST_LIMIT}, public_key TEXT);
  CREATE TABLE IF NOT EXISTS sessions (hash TEXT NOT NULL UNIQUE, account INTEGER NOT NULL REFERENCES accounts, time INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sign_ins (account INTEGER NOT NULL REFERENCES accounts, address TEXT NOT NULL, time INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS talks (id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES accounts, deck TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, upto INTEGER NOT NULL DEFAULT 0, oldest INTEGER NOT NULL DEFAULT 0, lowest INTEGER NOT NULL DEFAULT 0, time INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS runs (talk TEXT NOT NULL REFERENCES talks, run TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (talk, run)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS shares (talk TEXT NOT NULL REFERENCES talks, account INTEGER NOT NULL REFERENCES accounts, role TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (talk, account)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS shares_of_account ON shares (account);
  CREATE TABLE IF NOT EXISTS changes (talk TEXT NOT NULL REFERENCES talks, n INTEGER NOT NULL, base INTEGER NOT NULL, client TEXT NOT NULL, seq INTEGER NOT NULL, account INTEGER NOT NULL, time INTEGER NOT NULL, box BLOB NOT NULL, PRIMARY KEY (talk, n), UNIQUE (talk, client, seq));
  CREATE TABLE IF NOT EXISTS parts (talk TEXT NOT NULL REFERENCES talks, id TEXT NOT NULL, n INTEGER NOT NULL, version TEXT NOT NULL, account INTEGER NOT NULL, time INTEGER NOT NULL, head TEXT NOT NULL, size INTEGER NOT NULL, file TEXT, PRIMARY KEY (talk, id));
`;

type AccountRow = { id: number; login: string; name: string; avatar_url: string; email: string; used: number; max: number; public_key: string | null };
type TalkRow = { id: string; owner: number; deck: string; n: number; upto: number; oldest: number; lowest: number; role: SyncRole };
type PartRow = SealedPart & { file: string | null };
type GithubUser = { id: number; login: string; name: string | null; email: string | null; avatar_url: string | null };

class Refusal extends Error {
  readonly status: number;
  readonly code: string;
  readonly n: number | undefined;

  constructor(status: number, code: string, message: string, n?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.n = n;
  }
}

const notFound = () => new Refusal(404, 'not-found', 'this was not found');
const invalid = () => new Refusal(400, 'invalid', 'this request is not valid');
const storageFull = () => new Refusal(507, 'storage-full', 'the storage of the owner of this talk is full');
const changed = () => new Refusal(409, 'changed', 'this was changed in the meantime');

function answer(res: ServerResponse, status: number, data: unknown): void {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': body.length });
  res.end(body);
}

function lengthOf(req: IncomingMessage, max: number): number {
  const length = Number(req.headers['content-length'] ?? 0);
  if (!Number.isSafeInteger(length) || req.headers['transfer-encoding']) throw invalid();
  if (length > max) throw new Refusal(413, 'too-large', 'this is larger than the largest upload');
  return length;
}

async function bodyOf(req: IncomingMessage, max: number): Promise<Buffer> {
  lengthOf(req, max);
  const pieces: Buffer[] = [];
  for await (const piece of req) pieces.push(piece as Buffer);
  return Buffer.concat(pieces);
}

async function jsonOf(req: IncomingMessage): Promise<Record<string, unknown>> {
  try {
    return Object(JSON.parse((await bodyOf(req, JSON_MAX)).toString('utf8')));
  } catch (e) {
    throw e instanceof Refusal ? e : invalid();
  }
}

function matching(value: unknown, form: RegExp): string {
  if (typeof value !== 'string' || !form.test(value)) throw invalid();
  return value;
}

function numberOf(value: string | null | undefined): number {
  const n = /^\d{1,15}$/.test(value ?? '') ? Number(value) : NaN;
  if (Number.isNaN(n)) throw invalid();
  return n;
}

function addressOf(req: IncomingMessage): string {
  const address = req.socket.remoteAddress ?? '';
  const visitor = req.headers['cf-connecting-ip'];
  return typeof visitor === 'string' && /^(::ffff:)?127\.|^::1$/.test(address) ? visitor.slice(0, 64) : address;
}

function networkOf(address: string): string {
  if (!isIPv6(address) || address.startsWith('::ffff:')) return address;
  const [first, last] = address.split('::').map((side) => side.split(':').filter(Boolean));
  return [...first, ...Array<string>(last ? 8 - first.length - last.length : 0).fill('0'), ...(last ?? [])].slice(0, 4).join(':');
}

export class SyncServer {
  private readonly config: ServerConfig;
  private readonly log: (message: string) => void;
  private readonly files: string;
  private readonly database: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private readonly run = randomBytes(6).toString('base64url');
  private readonly waiting = new Map<string, Set<() => void>>();
  private readonly attempts = new Map<string, { count: number; until: number }>();
  private unused = new Set<string>();
  private stopping = false;

  constructor(config: ServerConfig, log: (message: string) => void) {
    this.config = config;
    this.log = log;
    const dir = join(config.dataDir, 'sync');
    this.files = join(dir, 'files');
    mkdirSync(this.files, { recursive: true, mode: 0o700 });
    this.database = new DatabaseSync(join(dir, 'sync.sqlite'));
    this.database.exec(TABLES);
    this.purge();
  }

  purge(): void {
    const now = Date.now();
    this.all('DELETE FROM sign_ins WHERE time < ?', now - SIGN_IN_KEPT);
    this.all('DELETE FROM sessions WHERE time < ?', now - SIGN_IN_KEPT);
    for (const [address, { until }] of this.attempts) if (until <= now) this.attempts.delete(address);
    const used = new Set(this.all<{ file: string }>('SELECT file FROM parts WHERE file IS NOT NULL').map(({ file }) => file));
    const unused = readdirSync(this.files).filter((file) => !used.has(file));
    for (const file of unused) if (this.unused.has(file)) rmSync(join(this.files, file), { force: true });
    this.unused = new Set(unused);
  }

  stop(): void {
    this.stopping = true;
    for (const talk of [...this.waiting.keys()]) this.wake(talk);
  }

  close(): void {
    if (this.database.isOpen) this.database.close();
  }

  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    try {
      await this.route(req, res, url);
    } catch (e) {
      req.resume();
      if (res.destroyed) return;
      if (e instanceof Refusal) return answer(res, e.status, { code: e.code, error: e.message, n: e.n });
      this.log(`${req.method} ${url.pathname} failed: ${(e as Error).message}`);
      if (res.headersSent) res.destroy();
      else answer(res, 500, { code: 'failed', error: 'internal server error' });
    }
  }

  private async route(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const [first, id = '', what, name = '', ...more] = url.pathname.slice(SYNC_PATH.length).split('/');
    if (more.length) throw notFound();
    const at = [req.method, first, id && '*', what, name && '*'].filter(Boolean).join(' ');
    if (at === 'POST sign-in') return answer(res, 200, { session: await this.signIn(req) });

    const account = this.signedIn(req);
    if (at === 'GET account') return answer(res, 200, infoOf(account));
    if (at === 'PUT account *' && id === 'key') return answer(res, 200, this.setKey(account, await jsonOf(req)));
    if (at === 'PUT accounts *') return answer(res, 200, this.setLimit(account, numberOf(id), await jsonOf(req)));
    if (at === 'GET talks') return answer(res, 200, this.talksOf(account));
    if (first !== 'talks') throw notFound();

    const query = url.searchParams;
    matching(id, ID);
    if (at === 'PUT talks *') return answer(res, 200, await this.create(req, account, id, matching(query.get('deck'), ID)));
    if (at === 'GET talks * changes') return this.feed(req, res, account, id, query);
    if (at === 'POST talks * changes') return answer(res, 200, await this.change(req, account, id, query));
    if (at === 'GET talks * parts *') return this.read(res, account, id, name);
    if (at === 'PUT talks * parts *') return answer(res, 200, await this.write(req, account, id, matching(name, ID), query));
    if (at === 'PUT talks * people *') return answer(res, 200, this.share(req, account, id, numberOf(name), query.get('role')));
    if (at === 'DELETE talks * people *') return answer(res, 200, this.unshare(account, id, numberOf(name)));
    throw notFound();
  }

  private statement(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) this.statements.set(sql, (statement = this.database.prepare(sql)));
    return statement;
  }

  private all<T>(sql: string, ...values: SQLInputValue[]): T[] {
    return this.statement(sql).all(...values) as T[];
  }

  private one<T>(sql: string, ...values: SQLInputValue[]): T | undefined {
    return this.statement(sql).get(...values) as T | undefined;
  }

  private together<T>(work: () => T): T {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.database.exec('COMMIT');
      return result;
    } catch (e) {
      try {
        this.database.exec('ROLLBACK');
      } catch {}
      throw e;
    }
  }

  private limitSignIns(req: IncomingMessage): void {
    const network = networkOf(addressOf(req));
    const now = Date.now();
    const known = this.attempts.get(network);
    const attempts = known && known.until > now ? known : { count: 0, until: now + SIGN_INS_WITHIN };
    this.attempts.set(network, attempts);
    if (++attempts.count > SIGN_INS_MAX) throw new Refusal(429, 'too-many', 'there were too many sign-ins from this address, try again in a few minutes');
  }

  private async signIn(req: IncomingMessage): Promise<string> {
    const { githubDesktopClientId: id, githubDesktopClientSecret: secret, githubApiBase: api } = this.config;
    if (!id || !secret) throw new Refusal(503, 'closed', 'the desktop app is not registered at GitHub yet');
    const token = matching((await jsonOf(req)).token, TOKEN);
    this.limitSignIns(req);
    const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'tycho-talk-web' };
    const signal = AbortSignal.timeout(GITHUB_TIMEOUT);
    const noAnswer = () => new Refusal(502, 'github', 'GitHub could not check the sign-in');
    const github = (path: string, init: RequestInit): Promise<Response> =>
      fetch(`${api}${path}`, { ...init, signal }).catch(() => {
        throw noAnswer();
      });
    const checked = await github(`/applications/${id}/token`, {
      method: 'POST',
      headers: { ...headers, Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}` },
      body: JSON.stringify({ access_token: token }),
    });
    if (checked.status === 404 || checked.status === 422) throw new Refusal(403, 'token', 'GitHub does not know this token as one of the desktop app');
    if (!checked.ok) throw noAnswer();
    const { scopes } = (await checked.json()) as { scopes: string[] | null };
    if (!scopes || scopes.some((scope) => !SCOPES.has(scope))) throw new Refusal(403, 'scope', 'this token may do more than the server is allowed to do');

    const ask = async <T>(path: string): Promise<T> => {
      const response = await github(path, { headers: { ...headers, Authorization: `Bearer ${token}` } });
      if (!response.ok) throw noAnswer();
      return (await response.json()) as T;
    };
    const user = await ask<GithubUser>('/user');
    const email = user.email ?? (await ask<{ email: string; primary: boolean }[]>('/user/emails')).find(({ primary }) => primary)?.email ?? '';
    const session = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.together(() => {
      this.all(
        'INSERT INTO accounts (id, login, name, avatar_url, email) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET login = excluded.login, name = excluded.name, avatar_url = excluded.avatar_url, email = excluded.email',
        user.id,
        user.login,
        user.name?.trim() || user.login,
        user.avatar_url ?? '',
        email,
      );
      this.all('INSERT INTO sessions (hash, account, time) VALUES (?, ?, ?)', hashToken(session), user.id, now);
      this.all('INSERT INTO sign_ins (account, address, time) VALUES (?, ?, ?)', user.id, addressOf(req), now);
    });
    return session;
  }

  private signedIn(req: IncomingMessage): AccountRow {
    const found = this.one<AccountRow>(
      'SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account WHERE s.hash = ? AND s.time >= ?',
      bearerOf(req)?.hash ?? '',
      Date.now() - SIGN_IN_KEPT,
    );
    if (!found) throw new Refusal(401, 'signed-out', 'sign in first');
    return found;
  }

  private setKey(account: AccountRow, { publicKey }: Record<string, unknown>): AccountInfo {
    const key = matching(publicKey, PUBLIC_KEY);
    const set = this.one<AccountRow>('UPDATE accounts SET public_key = ? WHERE id = ? AND (public_key IS NULL OR public_key = ?) RETURNING *', key, account.id, key);
    if (!set) throw new Refusal(409, 'another-key', 'this account has another key');
    return infoOf(set);
  }

  private setLimit(admin: AccountRow, id: number, { limit }: Record<string, unknown>): AccountInfo {
    if (!this.config.adminExternalIds.includes(`github:${admin.id}`)) throw new Refusal(403, 'forbidden', 'only an admin can change a limit');
    if (!Number.isSafeInteger(limit) || (limit as number) < 0) throw invalid();
    const set = this.one<AccountRow>('UPDATE accounts SET max = ? WHERE id = ? RETURNING *', limit as number, id);
    if (!set) throw notFound();
    return infoOf(set);
  }

  private talksOf(account: AccountRow): TalkInfo[] {
    return this.all<TalkInfo>('SELECT t.id, s.role, t.owner, s.key, t.time FROM shares s JOIN talks t ON t.id = s.talk WHERE s.account = ? ORDER BY t.time DESC', account.id);
  }

  private access(account: AccountRow, id: string, needs: 'read' | 'edit' | 'own'): TalkRow {
    const talk = this.one<TalkRow>('SELECT t.*, s.role FROM shares s JOIN talks t ON t.id = s.talk WHERE s.talk = ? AND s.account = ?', id, account.id);
    if (!talk) throw notFound();
    if ((needs === 'edit' && !canEdit(talk.role)) || (needs === 'own' && talk.role !== 'owner')) throw new Refusal(403, 'forbidden', 'your role in this talk does not allow this');
    return talk;
  }

  private pastOf(talk: string): Version[] {
    return this.all<{ run: string; n: number }>('SELECT run, n FROM runs WHERE talk = ? ORDER BY n DESC LIMIT ?', talk, PAST_KEPT)
      .reverse()
      .map(({ run, n }) => formatVersion(run, n));
  }

  private numberAt(talk: string, version: string | null): number {
    const at = parseVersion(version);
    if (!at) throw invalid();
    if (!knows(this.pastOf(talk), version!)) throw new Refusal(409, 'unknown', 'the server has an older copy of this talk');
    return at.n;
  }

  private next(talk: string): { n: number; version: Version; time: number } {
    const time = Date.now();
    const { n } = this.one<{ n: number }>('UPDATE talks SET n = n + 1, time = ? WHERE id = ? RETURNING n', time, talk)!;
    this.all('INSERT INTO runs (talk, run, n) VALUES (?, ?, ?) ON CONFLICT (talk, run) DO UPDATE SET n = excluded.n', talk, this.run, n);
    return { n, version: formatVersion(this.run, n), time };
  }

  private charge(owner: number, bytes: number): void {
    this.fits(owner, bytes);
    this.all('UPDATE accounts SET used = used + ? WHERE id = ?', bytes, owner);
  }

  private fits(owner: number, bytes: number): void {
    const { used, max } = this.one<AccountRow>('SELECT used, max FROM accounts WHERE id = ?', owner)!;
    if (bytes > 0 && used + bytes > max) throw storageFull();
  }

  private async create(req: IncomingMessage, account: AccountRow, id: string, deck: string): Promise<{ version: Version }> {
    const key = matching(req.headers[KEY], SEALED);
    const free = () => {
      if (this.one('SELECT id FROM talks WHERE id = ?', id)) throw new Refusal(409, 'taken', 'another talk has this identifier');
    };
    free();
    this.fits(account.id, lengthOf(req, this.config.uploadMaxBytes));
    return this.stored(req, (upload) => {
      free();
      this.all('INSERT INTO talks (id, owner, deck, time) VALUES (?, ?, ?, ?)', id, account.id, deck, Date.now());
      this.all('INSERT INTO shares (talk, account, role, key) VALUES (?, ?, ?, ?)', id, account.id, 'owner', key);
      const { version } = this.putPart(req, account, { id, owner: account.id }, deck, upload);
      return { version };
    });
  }

  private feedAt(account: AccountRow, id: string, past: Version[]): Feed {
    const { role, deck, oldest, upto } = this.access(account, id, 'read');
    const known = this.pastOf(id);
    const common = commonOf(past, known);
    const follows = common !== null && common >= oldest && common === parseVersion(past.at(-1))!.n;
    const from = follows ? common : upto;
    const changes = this.all<Omit<SealedChange, 'box'> & { box: Uint8Array }>('SELECT n, base, client, seq, account, time, box FROM changes WHERE talk = ? AND n > ? ORDER BY n', id, from);
    const parts = this.all<SealedPart>('SELECT id, version, account, time, size, head FROM parts WHERE talk = ? AND n > ?', id, follows ? from : -1);
    return { role, deck, past: known, common, follows, upto, changes: changes.map((change) => ({ ...change, box: Buffer.from(change.box).toString('base64url') })), parts };
  }

  private async feed(req: IncomingMessage, res: ServerResponse, account: AccountRow, id: string, query: URLSearchParams): Promise<void> {
    const past = (query.get('past') || '').split(',').filter(Boolean);
    if (past.some((version) => !parseVersion(version))) throw invalid();
    const until = Date.now() + Math.min(numberOf(query.get('wait') ?? '0'), WAIT_MAX);
    for (;;) {
      const feed = this.feedAt(account, id, past);
      const left = until - Date.now();
      if (!feed.follows || feed.changes.length || feed.parts.length || left <= 0 || this.stopping) return answer(res, 200, feed);
      await this.changedIn(id, left, res);
      if (res.destroyed) return;
    }
  }

  private changedIn(talk: string, ms: number, res: ServerResponse): Promise<void> {
    return new Promise((done) => {
      const waiting = this.waiting.get(talk) ?? new Set();
      this.waiting.set(talk, waiting);
      const end = () => {
        clearTimeout(timer);
        res.off('close', end);
        waiting.delete(end);
        if (!waiting.size) this.waiting.delete(talk);
        done();
      };
      const timer = setTimeout(end, ms);
      res.once('close', end);
      waiting.add(end);
    });
  }

  private wake(talk: string): void {
    for (const end of [...(this.waiting.get(talk) ?? [])]) end();
  }

  private async change(req: IncomingMessage, account: AccountRow, id: string, query: URLSearchParams): Promise<{ n: number }> {
    const client = matching(query.get('client'), ID);
    const seq = numberOf(query.get('seq'));
    this.access(account, id, 'edit');
    const box = await bodyOf(req, this.config.uploadMaxBytes);
    const n = this.together(() => {
      const talk = this.access(account, id, 'edit');
      const earlier = this.one<{ n: number }>('SELECT n FROM changes WHERE talk = ? AND client = ? AND seq = ?', id, client, seq);
      if (earlier) return earlier.n;
      const base = this.numberAt(id, query.get('base'));
      if (base < talk.lowest || base < talk.n - WINDOW || (query.has('newest') && base < talk.n)) throw new Refusal(409, 'stale', 'this change is based on a text that is too old', talk.n);
      this.charge(talk.owner, box.length);
      const { n, time } = this.next(id);
      this.all('INSERT INTO changes (talk, n, base, client, seq, account, time, box) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', id, n, base, client, seq, account.id, time, box);
      return n;
    });
    this.wake(id);
    return { n };
  }

  private async read(res: ServerResponse, account: AccountRow, id: string, name: string): Promise<void> {
    this.access(account, id, 'read');
    const part = this.one<PartRow>('SELECT version, size, file FROM parts WHERE talk = ? AND id = ?', id, name);
    if (!part?.file) throw notFound();
    const fd = openSync(join(this.files, part.file), 'r');
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Length': part.size, [VERSION]: part.version });
    await pipeline(createReadStream('', { fd }), res).catch(() => {});
  }

  private async write(req: IncomingMessage, account: AccountRow, id: string, name: string, query: URLSearchParams): Promise<Omit<SealedPart, 'head'>> {
    const was = query.get('was') ?? '';
    const checked = () => {
      const talk = this.access(account, id, 'edit');
      const part = this.one<PartRow>('SELECT version, size FROM parts WHERE talk = ? AND id = ?', id, name);
      if ((part?.version ?? '') !== was) throw changed();
      const upto = name === talk.deck ? this.numberAt(id, query.get('upto')) : null;
      if (upto !== null && (upto < talk.upto || this.one('SELECT n FROM changes WHERE talk = ? AND n > ? AND base < ?', id, upto, upto))) throw changed();
      return { talk, upto, more: lengthOf(req, this.config.uploadMaxBytes) - (part?.size ?? 0) };
    };
    const { talk, upto, more } = checked();
    this.fits(talk.owner, more);
    if (upto !== null) this.all('UPDATE talks SET lowest = max(lowest, ?) WHERE id = ?', upto, id);
    const part = await this.stored(req, (upload) => {
      const { talk, upto } = checked();
      const part = this.putPart(req, account, talk, name, upload);
      if (upto !== null) {
        const [{ freed }] = this.all<{ freed: number }>('SELECT coalesce(sum(length(box)), 0) AS freed FROM changes WHERE talk = ? AND n <= ?', id, talk.upto);
        this.all('DELETE FROM changes WHERE talk = ? AND n <= ?', id, talk.upto);
        this.all('UPDATE talks SET oldest = upto, upto = ? WHERE id = ?', upto, id);
        this.charge(talk.owner, -freed);
      }
      return part;
    });
    this.wake(id);
    return part;
  }

  private async stored<T>(req: IncomingMessage, commit: (upload: { file: string | null; size: number }) => T): Promise<T> {
    const size = lengthOf(req, this.config.uploadMaxBytes);
    const file = size ? randomBytes(16).toString('base64url') : null;
    if (file) {
      const handle = await open(join(this.files, file), 'wx', 0o600);
      try {
        for await (const piece of req) await handle.write(piece as Buffer);
        await handle.sync();
      } finally {
        await handle.close();
      }
    }
    return this.together(() => commit({ file, size }));
  }

  private putPart(req: IncomingMessage, account: AccountRow, talk: { id: string; owner: number }, name: string, { file, size }: { file: string | null; size: number }): Omit<SealedPart, 'head'> {
    const head = matching(req.headers[HEAD], SEALED);
    const before = this.one<PartRow>('SELECT size FROM parts WHERE talk = ? AND id = ?', talk.id, name);
    this.charge(talk.owner, size - (before?.size ?? 0));
    const { n, version, time } = this.next(talk.id);
    this.all('INSERT OR REPLACE INTO parts (talk, id, n, version, account, time, head, size, file) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', talk.id, name, n, version, account.id, time, head, size, file);
    return { id: name, version, account: account.id, time, size };
  }

  private share(req: IncomingMessage, account: AccountRow, id: string, person: number, role: string | null): Record<string, never> {
    const talk = this.access(account, id, 'own');
    const key = matching(req.headers[KEY], SEALED);
    if (role !== 'editor' && role !== 'viewer') throw invalid();
    if (person === talk.owner) throw new Refusal(409, 'owner', 'the owner of a talk keeps this role');
    if (!this.one('SELECT id FROM accounts WHERE id = ?', person)) throw notFound();
    this.all('INSERT OR REPLACE INTO shares (talk, account, role, key) VALUES (?, ?, ?, ?)', id, person, role, key);
    return {};
  }

  private unshare(account: AccountRow, id: string, person: number): Record<string, never> {
    const talk = this.access(account, id, 'own');
    if (person === talk.owner) throw new Refusal(409, 'owner', 'the owner of a talk keeps this role');
    this.all('DELETE FROM shares WHERE talk = ? AND account = ?', id, person);
    return {};
  }
}

const infoOf = ({ id, login, name, avatar_url, email, used, max, public_key }: AccountRow): AccountInfo => ({ id, login, name, avatarUrl: avatar_url, email, used, limit: max, publicKey: public_key });
