import { randomBytes } from 'node:crypto';
import { closeSync, createReadStream, existsSync, fsync, mkdirSync, openSync, readdirSync, rmSync, statfsSync } from 'node:fs';
import { open } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIPv6 } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { canEdit, formatVersion, parseVersion, type Version } from '../../src/session/protocol.ts';
import {
  BOX_MAX,
  CHANGE_MAX,
  commonOf,
  FORMAT,
  HEAD,
  KEY,
  knows,
  NEWER_FORMAT,
  pastUntil,
  SYNC_PATH,
  VERSION,
  WINDOW,
  type AccountInfo,
  type Feed,
  type SealedChange,
  type SealedPart,
  type SyncRole,
  type TalkInfo,
} from '../../src/sync/protocol.ts';
import { bearerOf } from './auth.ts';
import type { ServerConfig } from './config.ts';
import { Busy, closed, DELETED_KEPT_DAYS, Gate, MAX_TALKS, Pace, Turns } from './limits.ts';
import { hashToken, type AppStore } from './store.ts';

const DAY = 24 * 60 * 60 * 1000;
const SIGN_IN_KEPT = 30 * DAY;
const CHECKED_KEPT = 10 * 60 * 1000;
const CHECKS_OF_KNOWN = 200;
const CHECKS_OF_OTHERS = 100;
const FAILED_MAX = 10;
const CHECKS_AT_ONCE = 20;
const CHECKS_WAITING = 100;
const SIGN_INS_OF_TOKEN = 20;
const UPLOAD_KEPT = DAY;
const FIRST_LIMIT = 1_000_000_000;
const DISK_LEFT = 5_000_000_000;
const ROW_BYTES = 256;
const BLOCK_BYTES = 4096;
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
  PRAGMA fullfsync = OFF;
  PRAGMA checkpoint_fullfsync = ON;
  CREATE TABLE IF NOT EXISTS accounts (id INTEGER PRIMARY KEY, login TEXT NOT NULL, name TEXT NOT NULL, avatar_url TEXT NOT NULL, email TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, max INTEGER NOT NULL DEFAULT ${FIRST_LIMIT}, public_key TEXT);
  CREATE TABLE IF NOT EXISTS sessions (hash TEXT NOT NULL UNIQUE, account INTEGER NOT NULL REFERENCES accounts, time INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sign_ins (account INTEGER NOT NULL REFERENCES accounts, address TEXT NOT NULL, time INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS talks (id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES accounts, deck TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, upto INTEGER NOT NULL DEFAULT 0, oldest INTEGER NOT NULL DEFAULT 0, format INTEGER NOT NULL DEFAULT 0, time INTEGER NOT NULL, deleted INTEGER) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS runs (talk TEXT NOT NULL REFERENCES talks, run TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (talk, run)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS shares (talk TEXT NOT NULL REFERENCES talks, account INTEGER NOT NULL REFERENCES accounts, role TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY (talk, account)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS shares_of_account ON shares (account);
  CREATE TABLE IF NOT EXISTS changes (talk TEXT NOT NULL REFERENCES talks, n INTEGER NOT NULL, base INTEGER NOT NULL, client TEXT NOT NULL, seq INTEGER NOT NULL, account INTEGER NOT NULL, time INTEGER NOT NULL, box BLOB NOT NULL, PRIMARY KEY (talk, n), UNIQUE (talk, client, seq));
  CREATE TABLE IF NOT EXISTS parts (talk TEXT NOT NULL REFERENCES talks, id TEXT NOT NULL, n INTEGER NOT NULL, version TEXT NOT NULL, account INTEGER NOT NULL, time INTEGER NOT NULL, head TEXT NOT NULL, file TEXT, PRIMARY KEY (talk, id));
  CREATE INDEX IF NOT EXISTS parts_in_order ON parts (talk, n);
  CREATE TABLE IF NOT EXISTS pieces (talk TEXT NOT NULL, file TEXT NOT NULL, i INTEGER NOT NULL, owner INTEGER NOT NULL REFERENCES accounts, path TEXT NOT NULL, size INTEGER NOT NULL, time INTEGER NOT NULL, PRIMARY KEY (talk, owner, file, i));
  CREATE TABLE IF NOT EXISTS erased (talk TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES accounts) WITHOUT ROWID;
`;

type AccountRow = { id: number; login: string; name: string; avatar_url: string; email: string; used: number; max: number; public_key: string | null };
type TalkRow = { id: string; owner: number; deck: string; n: number; upto: number; oldest: number; role: SyncRole };
type PartRow = SealedPart & { file: string | null };
type PieceRow = { path: string; size: number };
type OwnedTalk = { id: string; owner: number };
type PartInfo = Omit<SealedPart, 'head'>;
type Upload = { owner: number; file: string; n: number; stored: number; replaced: number };
type Count = { count: number; until: number };
type Checked = { user: Promise<GithubUser>; until: number };
type GithubUser = { id: number; login: string; name: string | null; email: string | null; avatar_url: string | null };

class Refusal extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const notFound = () => new Refusal(404, 'not-found', 'this was not found');
const invalid = () => new Refusal(400, 'invalid', 'this request is not valid');
const tooMany = () => new Refusal(429, 'too-many', 'too many sign-ins were checked, try again in a few minutes');
const storageFull = (of: string) => new Refusal(507, 'storage-full', `the ${of} is full`);
const taken = () => new Refusal(409, 'taken', 'another talk has this identifier');
const isRefused = (e: unknown) => e instanceof Refusal && e.status === 403;
const changed = () => new Refusal(409, 'changed', 'this was changed in the meantime');
const erased = () => new Refusal(410, 'erased', 'this talk was erased by its owner');

function answer(res: ServerResponse, status: number, data: unknown): void {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': body.length });
  res.end(body);
}

function lengthOf(req: IncomingMessage, max: number): number {
  const length = Number(req.headers['content-length'] ?? 0);
  if (!Number.isSafeInteger(length) || req.headers['transfer-encoding']) throw invalid();
  if (length > max) throw new Refusal(413, 'too-large', 'this is larger than the largest request');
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

const flushed = (file: number) => new Promise<void>((done, fail) => fsync(file, (e) => (e ? fail(e) : done())));
const counted = (size: number) => Math.ceil(size / BOX_MAX) * ROW_BYTES + Math.ceil(size / BLOCK_BYTES) * BLOCK_BYTES;
const countedFile = (pieces: { size: number }[]) => pieces.reduce((sum, { size }) => sum + counted(size), 0);

export class SyncServer {
  private readonly config: ServerConfig;
  private readonly log: (message: string) => void;
  private readonly store: Pick<AppStore, 'isDisabled'>;
  private readonly freeBytes: () => number;
  private readonly dir: string;
  private readonly files: string;
  private readonly database: DatabaseSync;
  private readonly journal: number;
  private readonly statements = new Map<string, StatementSync>();
  private readonly run = randomBytes(6).toString('base64url');
  private readonly waiting = new Map<string, Set<() => void>>();
  private readonly counts = new Map<string, Count>();
  private readonly checked = new Map<string, Checked>();
  private readonly open = new Map<ServerResponse, number>();
  private readonly nextChecks: (() => void)[] = [];
  private readonly gate = new Gate(new Pace(5000, 100), 500);
  private readonly uploads = new Turns(Infinity, 2);
  private readonly answers = new Turns(Infinity, 4);
  private checking = 0;
  private flushing: Promise<void> = Promise.resolve();
  private nextFlush: Promise<void> | null = null;
  private isFlushed = true;
  private unused = new Set<string>();
  private stopping = false;

  constructor(config: ServerConfig, log: (message: string) => void, store: Pick<AppStore, 'isDisabled'>, freeBytes?: () => number) {
    this.config = config;
    this.log = log;
    this.store = store;
    this.dir = join(config.dataDir, 'sync');
    this.files = join(this.dir, 'files');
    this.freeBytes =
      freeBytes ??
      (() => {
        const { bavail, bsize } = statfsSync(this.dir);
        return bavail * bsize;
      });
    mkdirSync(this.files, { recursive: true, mode: 0o700 });
    const path = join(this.dir, 'sync.sqlite');
    this.database = new DatabaseSync(path);
    this.database.exec(TABLES);
    this.journal = openSync(`${path}-wal`, 'r+');
    this.purge();
  }

  purge(): void {
    const now = Date.now();
    this.all('DELETE FROM sign_ins WHERE time < ?', now - SIGN_IN_KEPT);
    this.all('DELETE FROM sessions WHERE time < ?', now - SIGN_IN_KEPT);
    this.all('DELETE FROM runs WHERE (SELECT count(*) FROM runs AS later WHERE later.talk = runs.talk AND later.n > runs.n) >= ?', PAST_KEPT);
    this.together(() => {
      const left = this.all<OwnedTalk & { file: string }>(
        'SELECT talk AS id, owner, file FROM pieces p WHERE NOT EXISTS (SELECT 1 FROM parts WHERE talk = p.talk AND file = p.file) GROUP BY talk, owner, file HAVING max(time) < ?',
        now - UPLOAD_KEPT,
      );
      for (const { file, ...talk } of left) this.charge(talk.owner, -this.removeFile(talk, file));
    });
    for (const talk of this.all<OwnedTalk>('SELECT id, owner FROM talks WHERE deleted <= ?', now - DELETED_KEPT_DAYS * DAY)) this.remove(talk);
    const inBackup = this.inBackup();
    if (!inBackup) return;
    const used = new Set([...this.all<PieceRow>('SELECT path FROM pieces'), ...inBackup].map(({ path }) => path));
    const unused = readdirSync(this.files).filter((path) => !used.has(path));
    for (const path of unused) if (this.unused.has(path)) rmSync(join(this.files, path), { force: true });
    this.unused = new Set(unused);
  }

  private inBackup(): PieceRow[] | null {
    const path = join(this.dir, 'backup.sqlite');
    if (!existsSync(path)) return [];
    try {
      const copy = new DatabaseSync(path, { readOnly: true });
      try {
        return copy.prepare('SELECT path FROM pieces').all() as PieceRow[];
      } finally {
        copy.close();
      }
    } catch (e) {
      this.log(`no file was removed, since sync/backup.sqlite was not read: ${(e as Error).message}`);
      return null;
    }
  }

  stop(): void {
    this.stopping = true;
    for (const talk of [...this.waiting.keys()]) this.wake(talk);
  }

  endDisabled(): void {
    for (const [res, account] of this.open) if (this.store.isDisabled(account)) res.destroy();
  }

  async close(): Promise<void> {
    await this.onDisk().catch(() => {});
    closeSync(this.journal);
    this.database.close();
  }

  private onDisk(): Promise<void> {
    return this.isFlushed ? this.flushing : this.flush();
  }

  private flush(): Promise<void> {
    this.nextFlush ??= this.flushing
      .catch(() => {})
      .then(() => {
        this.nextFlush = null;
        this.isFlushed = true;
        this.flushing = flushed(this.journal);
        this.flushing.catch((e) => {
          this.isFlushed = false;
          this.log(`the database was not flushed to the disk: ${(e as Error).message}`);
        });
        return this.flushing;
      });
    return this.nextFlush;
  }

  async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    try {
      await this.route(req, res, url);
    } catch (e) {
      req.resume();
      if (res.destroyed) return;
      if (e instanceof Refusal) return answer(res, e.status, { code: e.code, error: e.message });
      if (e instanceof Busy) return answer(res, e.status, { code: 'too-many', error: e.message });
      this.log(`${req.method} ${url.pathname} failed: ${(e as Error).message}`);
      if (res.headersSent) res.destroy();
      else answer(res, 500, { code: 'failed', error: 'internal server error' });
    }
  }

  private async route(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const [first, id = '', what, name = '', ...more] = url.pathname.slice(SYNC_PATH.length).split('/');
    if (more.length) throw notFound();
    const at = [req.method, first, id && '*', what, name && '*'].filter(Boolean).join(' ');
    const query = url.searchParams;
    if (at === 'POST sign-in') return this.answerFlushed(res, { session: await this.signIn(req) });

    const account = this.signedIn(req);
    const person = String(account.id);
    this.gate.enter(person, res);
    this.open.set(res, account.id);
    res.once('close', () => this.open.delete(res));
    if (at === 'DELETE sign-in') return this.answerFlushed(res, this.signOut(req));
    if (at === 'GET account') return this.answerFlushed(res, infoOf(account));
    if (at === 'PUT account *' && id === 'key') return this.answerFlushed(res, this.setKey(account, await jsonOf(req)));
    if (at === 'PUT accounts *') return this.answerFlushed(res, this.setLimit(account, numberOf(id), await jsonOf(req)));
    if (at === 'GET talks')
      return this.answers.run(person, async () => {
        await this.answerFlushed(res, this.talksOf(account));
        await closed(res);
      });
    if (first !== 'talks') throw notFound();

    matching(id, ID);
    if (at === 'PUT talks *') return this.answerFlushed(res, this.create(req, account, id, query));
    if (at === 'PUT talks * deleted') return this.answerFlushed(res, this.setDeleted(account, id, Date.now()));
    if (at === 'DELETE talks * deleted') return this.answerFlushed(res, this.setDeleted(account, id, null));
    if (at === 'GET talks * changes') return this.feed(req, res, account, id, query);
    if (at === 'POST talks * changes') return this.answerFlushed(res, await this.uploads.run(person, () => this.change(req, account, id, query)), id);
    if (at === 'GET talks * pieces *') return this.answerFlushed(res, { n: this.uploadOf(account, id, matching(name, ID), query).n });
    if (at === 'PUT talks * pieces *')
      return this.answerFlushed(res, await this.orDropped(id, query, () => this.uploads.run(person, () => this.piece(req, account, id, matching(name, ID), query))));
    if (at === 'GET talks * parts *') return this.read(res, account, id, matching(name, ID), query);
    if (at === 'PUT talks * parts *')
      return this.answerFlushed(res, await this.orDropped(id, query, () => this.write(req, account, id, matching(name, ID), query)), id);
    if (at === 'PUT talks * people *') return this.answerFlushed(res, this.share(req, account, id, numberOf(name), query.get('role')));
    if (at === 'DELETE talks * people *') return this.answerFlushed(res, this.unshare(account, id, numberOf(name)));
    throw notFound();
  }

  private async answerFlushed(res: ServerResponse, data: unknown, written?: string): Promise<void> {
    await this.onDisk();
    if (written) this.wake(written);
    answer(res, 200, data);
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
      this.isFlushed = false;
      return result;
    } catch (e) {
      try {
        this.database.exec('ROLLBACK');
      } catch {}
      throw e;
    }
  }

  private countOf(what: string): number {
    const known = this.counts.get(what);
    return known && known.until > Date.now() ? known.count : 0;
  }

  private add(what: string): void {
    const count = this.countOf(what) + 1;
    this.counts.set(what, { count, until: count > 1 ? this.counts.get(what)!.until : Date.now() + CHECKED_KEPT });
  }

  private isKnown(network: string): boolean {
    const signIns = this.all<{ address: string }>('SELECT DISTINCT address FROM sign_ins WHERE time >= ?', Date.now() - SIGN_IN_KEPT);
    return signIns.some(({ address }) => networkOf(address) === network);
  }

  private budgetOf(network: string, account?: AccountRow): string {
    const own = `account ${account?.id}`;
    if (account && !this.countOf(own)) return own;
    const [all, max]: [string, number] = this.isKnown(network) ? ['known', CHECKS_OF_KNOWN] : ['others', CHECKS_OF_OTHERS];
    if (this.countOf(network) >= FAILED_MAX || this.countOf(all) >= max) throw tooMany();
    return all;
  }

  private async inTurn<T>(network: string, account: AccountRow | undefined, check: () => Promise<T>): Promise<T> {
    this.budgetOf(network, account);
    if (this.nextChecks.length >= CHECKS_WAITING) throw tooMany();
    if (this.checking < CHECKS_AT_ONCE) this.checking++;
    else await new Promise<void>((begin) => this.nextChecks.push(begin));
    try {
      this.add(this.budgetOf(network, account));
      return await check().catch((e) => {
        if (isRefused(e)) this.add(network);
        throw e;
      });
    } finally {
      const begin = this.nextChecks.shift();
      if (begin) begin();
      else this.checking--;
    }
  }

  private async userOf(req: IncomingMessage, token: string, check: () => Promise<GithubUser>): Promise<GithubUser> {
    const now = Date.now();
    for (const kept of [this.checked, this.counts]) for (const [what, { until }] of kept) if (until <= now) kept.delete(what);
    const hash = hashToken(token);
    const known = this.checked.get(hash);
    if (known) {
      if (this.countOf(hash) >= SIGN_INS_OF_TOKEN) throw tooMany();
      this.add(hash);
      return known.user;
    }
    const user = this.inTurn(networkOf(addressOf(req)), this.accountOf(req), check);
    this.checked.set(hash, { user, until: now + CHECKED_KEPT });
    user.catch((e) => isRefused(e) || this.checked.delete(hash));
    return user;
  }

  private async signIn(req: IncomingMessage): Promise<string> {
    const { githubDesktopClientId: id, githubDesktopClientSecret: secret } = this.config;
    if (!id || !secret) throw new Refusal(503, 'closed', 'the desktop app is not registered at GitHub yet');
    const token = matching((await jsonOf(req)).token, TOKEN);
    const user = await this.userOf(req, token, () => this.githubUser(token, id, secret));
    if (this.store.isDisabled(user.id)) throw new Refusal(403, 'disabled', 'this account is disabled');
    const session = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.together(() => {
      this.all(
        'INSERT INTO accounts (id, login, name, avatar_url, email) VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET login = excluded.login, name = excluded.name, avatar_url = excluded.avatar_url, email = excluded.email',
        user.id,
        user.login,
        user.name?.trim() || user.login,
        user.avatar_url ?? '',
        user.email ?? '',
      );
      this.all('DELETE FROM sessions WHERE hash = ? AND account = ?', bearerOf(req)?.hash ?? '', user.id);
      this.all('INSERT INTO sessions (hash, account, time) VALUES (?, ?, ?)', hashToken(session), user.id, now);
      this.all('INSERT INTO sign_ins (account, address, time) VALUES (?, ?, ?)', user.id, addressOf(req), now);
    });
    return session;
  }

  private async githubUser(token: string, id: string, secret: string): Promise<GithubUser> {
    const api = this.config.githubApiBase;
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
    return { ...user, email: user.email ?? (await ask<{ email: string; primary: boolean }[]>('/user/emails')).find(({ primary }) => primary)?.email ?? null };
  }

  private accountOf(req: IncomingMessage): AccountRow | undefined {
    return this.one<AccountRow>(
      'SELECT a.* FROM sessions s JOIN accounts a ON a.id = s.account WHERE s.hash = ? AND s.time >= ?',
      bearerOf(req)?.hash ?? '',
      Date.now() - SIGN_IN_KEPT,
    );
  }

  private signedIn(req: IncomingMessage): AccountRow {
    const found = this.accountOf(req);
    if (!found || this.store.isDisabled(found.id)) throw new Refusal(401, 'signed-out', 'sign in first');
    return found;
  }

  private signOut(req: IncomingMessage): Record<string, never> {
    this.together(() => this.all('DELETE FROM sessions WHERE hash = ?', bearerOf(req)!.hash));
    return {};
  }

  private setKey(account: AccountRow, { publicKey }: Record<string, unknown>): AccountInfo {
    const key = matching(publicKey, PUBLIC_KEY);
    const set = this.together(() =>
      this.one<AccountRow>('UPDATE accounts SET public_key = ? WHERE id = ? AND (public_key IS NULL OR public_key = ?) RETURNING *', key, account.id, key),
    );
    if (!set) throw new Refusal(409, 'another-key', 'this account has another key');
    return infoOf(set);
  }

  private setLimit(admin: AccountRow, id: number, { limit }: Record<string, unknown>): AccountInfo {
    if (!this.config.adminExternalIds.includes(`github:${admin.id}`)) throw new Refusal(403, 'forbidden', 'only an admin can change a limit');
    if (!Number.isSafeInteger(limit) || (limit as number) < 0) throw invalid();
    const set = this.together(() => this.one<AccountRow>('UPDATE accounts SET max = ? WHERE id = ? RETURNING *', limit as number, id));
    if (!set) throw notFound();
    return infoOf(set);
  }

  private talksOf(account: AccountRow): TalkInfo[] {
    return this.all<TalkInfo>(
      'SELECT t.id, s.role, t.owner, s.key, t.time, t.deleted AS deletedAt FROM shares s JOIN talks t ON t.id = s.talk WHERE s.account = ? ORDER BY t.time DESC',
      account.id,
    );
  }

  private access(account: AccountRow, id: string, needs: 'read' | 'edit' | 'own'): TalkRow {
    const talk = this.one<TalkRow>('SELECT t.*, s.role FROM shares s JOIN talks t ON t.id = s.talk WHERE s.talk = ? AND s.account = ?', id, account.id);
    if (!talk) throw this.erasedBy(id) === account.id ? erased() : notFound();
    if ((needs === 'edit' && !canEdit(talk.role)) || (needs === 'own' && talk.role !== 'owner'))
      throw new Refusal(403, 'forbidden', 'your role in this talk does not allow this');
    return talk;
  }

  private erasedBy(id: string): number | undefined {
    return this.one<{ owner: number }>('SELECT owner FROM erased WHERE talk = ?', id)?.owner;
  }

  private notErased(account: AccountRow, id: string): void {
    const owner = this.erasedBy(id);
    if (owner !== undefined) throw owner === account.id ? erased() : taken();
  }

  private writtenIn(format: number, talk: string): void {
    if (!format || format > FORMAT) throw invalid();
    if (!this.one('UPDATE talks SET format = ? WHERE id = ? AND format <= ? RETURNING id', format, talk, format))
      throw new Refusal(426, NEWER_FORMAT, 'this talk was written with a newer version of tycho.talk');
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

  private fits(owner: number, bytes: number, replaced = 0): void {
    const { used, max } = this.one<AccountRow>('SELECT used, max FROM accounts WHERE id = ?', owner)!;
    if (used + bytes - replaced > max) throw storageFull('storage of the owner of this talk');
    if (this.freeBytes() < DISK_LEFT) throw storageFull('disk of the server');
  }

  private charge(owner: number, bytes: number, replaced = 0): void {
    if (bytes > 0) this.fits(owner, bytes, replaced);
    this.all('UPDATE accounts SET used = used + ? WHERE id = ?', bytes, owner);
  }

  private filePieces({ id, owner }: OwnedTalk, file: string): PieceRow[] {
    return this.all<PieceRow>('SELECT path, size FROM pieces WHERE talk = ? AND owner = ? AND file = ? ORDER BY i', id, owner, file);
  }

  private removeFile({ id, owner }: OwnedTalk, file: string): number {
    return countedFile(this.all<PieceRow>('DELETE FROM pieces WHERE talk = ? AND owner = ? AND file = ? RETURNING path, size', id, owner, file));
  }

  private partOf(talk: string, id: string): PartRow | undefined {
    return this.one<PartRow>('SELECT id, version, account, time, head, file FROM parts WHERE talk = ? AND id = ?', talk, id);
  }

  private create(req: IncomingMessage, account: AccountRow, id: string, query: URLSearchParams): PartInfo {
    const key = matching(req.headers[KEY], SEALED);
    const deck = matching(query.get('deck'), ID);
    const file = matching(query.get('file'), ID);
    return this.together(() => {
      const talk = this.one<TalkRow>('SELECT owner FROM talks WHERE id = ?', id);
      const first = this.partOf(id, deck);
      if (talk?.owner === account.id && first?.file === file) return partInfo(first);
      if (talk) throw taken();
      this.notErased(account, id);
      const { count } = this.one<{ count: number }>('SELECT count(*) AS count FROM talks WHERE owner = ?', account.id)!;
      if (count >= MAX_TALKS) throw storageFull('account');
      this.all('INSERT INTO talks (id, owner, deck, time) VALUES (?, ?, ?, ?)', id, account.id, deck, Date.now());
      this.all('INSERT INTO shares (talk, account, role, key) VALUES (?, ?, ?, ?)', id, account.id, 'owner', key);
      this.charge(account.id, 2 * ROW_BYTES + key.length);
      return this.putPart(req, account, { id, owner: account.id }, deck, file);
    });
  }

  private remove({ id, owner }: OwnedTalk): void {
    this.together(() => {
      const files = this.all<{ owner: number; file: string }>('SELECT DISTINCT owner, file FROM pieces WHERE talk = ?', id);
      const removed = (table: string, of: string) =>
        this.all<{ size: number }>(`DELETE FROM ${table} WHERE talk = ? RETURNING length(${of}) AS size`, id).reduce(
          (sum, { size }) => sum + size + ROW_BYTES,
          0,
        );
      for (const { owner, file } of files) this.charge(owner, -this.removeFile({ id, owner }, file));
      const freed = removed('changes', 'box') + removed('parts', 'head') + removed('shares', 'key');
      this.all('DELETE FROM runs WHERE talk = ?', id);
      this.all('DELETE FROM talks WHERE id = ?', id);
      this.all('INSERT INTO erased (talk, owner) VALUES (?, ?)', id, owner);
      this.charge(owner, -freed - ROW_BYTES);
    });
    this.wake(id);
  }

  private setDeleted(account: AccountRow, id: string, now: number | null): Pick<TalkInfo, 'deletedAt'> {
    this.access(account, id, 'own');
    return this.together(() =>
      this.one('UPDATE talks SET deleted = iif(? IS NULL, NULL, coalesce(deleted, ?)) WHERE id = ? RETURNING deleted AS deletedAt', now, now, id)!,
    );
  }

  private pageEnd(id: string, changesFrom: number, partsFrom: number): number | null {
    const rows = this.statement(
      'SELECT n, length(box) AS size FROM changes WHERE talk = ? AND n > ? UNION ALL SELECT n, length(head) FROM parts WHERE talk = ? AND n > ? ORDER BY n',
    );
    let end: number | null = null;
    let left = BOX_MAX;
    for (const { n, size } of rows.iterate(id, changesFrom, id, partsFrom) as Iterable<{ n: number; size: number }>) {
      left -= size + ROW_BYTES;
      if (end !== null && left < 0) return end;
      end = n;
    }
    return null;
  }

  private feedAt(account: AccountRow, id: string, past: Version[], start: number | null): Feed {
    const { role, deck, oldest, upto } = this.access(account, id, 'read');
    const known = this.pastOf(id);
    const common = commonOf(past, known);
    const follows = common !== null && common >= oldest && common === parseVersion(past.at(-1))!.n;
    const about = { role, deck, common, follows, upto };
    if (start === null && !follows) return { ...about, past: known, more: false, changes: [], parts: [] };
    const partsFrom = start ?? common!;
    const changesFrom = start === null ? partsFrom : Math.max(start, upto);
    const end = this.pageEnd(id, changesFrom, partsFrom);
    const to = end ?? Number.MAX_SAFE_INTEGER;
    const changes = this.all<Omit<SealedChange, 'box'> & { box: Uint8Array }>(
      'SELECT n, base, client, seq, account, time, box FROM changes WHERE talk = ? AND n > ? AND n <= ? ORDER BY n',
      id,
      changesFrom,
      to,
    ).map((change) => ({ ...change, box: Buffer.from(change.box).toString('base64url') }));
    const parts = this.all<SealedPart>('SELECT id, version, account, time, head FROM parts WHERE talk = ? AND n > ? AND n <= ? ORDER BY n', id, partsFrom, to);
    return { ...about, past: end === null ? known : pastUntil(known, end), more: end !== null, changes, parts };
  }

  private async feed(req: IncomingMessage, res: ServerResponse, account: AccountRow, id: string, query: URLSearchParams): Promise<void> {
    const past = (query.get('past') || '').split(',').filter(Boolean);
    if (past.some((version) => !parseVersion(version))) throw invalid();
    const start = query.has('whole') ? numberOf(query.get('whole')) - 1 : null;
    const until = Date.now() + Math.min(numberOf(query.get('wait') ?? '0'), WAIT_MAX);
    while (!res.destroyed && !res.writableEnded) {
      let news: Promise<void> | undefined;
      await this.answers.run(String(account.id), async () => {
        const feed = this.feedAt(account, id, past, start);
        const left = until - Date.now();
        if (start === null && feed.follows && !feed.changes.length && !feed.parts.length && left > 0 && !this.stopping) {
          news = this.changedIn(id, left, res);
          return;
        }
        await this.answerFlushed(res, feed);
        await closed(res);
      });
      await news;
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
    const stored = () => this.one<{ n: number }>('SELECT n FROM changes WHERE talk = ? AND client = ? AND seq = ?', id, client, seq);
    const { owner } = this.access(account, id, 'edit');
    const earlier = stored();
    if (earlier) return earlier;
    this.fits(owner, lengthOf(req, CHANGE_MAX) + ROW_BYTES);
    const box = await bodyOf(req, CHANGE_MAX);
    return this.together(() => {
      const talk = this.access(account, id, 'edit');
      const earlier = stored();
      if (earlier) return earlier;
      this.writtenIn(box[0], id);
      const base = this.numberAt(id, query.get('base'));
      const own = this.one('SELECT n FROM changes WHERE talk = ? AND client = ? AND n > ?', id, client, base);
      if (own || base < talk.upto || base < talk.n - WINDOW) throw new Refusal(409, 'stale', 'this change is based on a text that is too old');
      this.charge(talk.owner, box.length + ROW_BYTES);
      const { n, time } = this.next(id);
      this.all(
        'INSERT INTO changes (talk, n, base, client, seq, account, time, box) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id,
        n,
        base,
        client,
        seq,
        account.id,
        time,
        box,
      );
      return { n };
    });
  }

  private async read(res: ServerResponse, account: AccountRow, id: string, name: string, query: URLSearchParams): Promise<void> {
    const talk = this.access(account, id, 'read');
    const part = this.partOf(id, name);
    if (!part?.file) throw notFound();
    if (query.has('version') && query.get('version') !== part.version) throw changed();
    const piece = this.filePieces(talk, part.file)[numberOf(query.get('i') ?? '0')];
    if (!piece) throw notFound();
    await this.onDisk();
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Cache-Control': 'no-store',
      'Content-Length': piece.size,
      [VERSION]: part.version,
      [HEAD]: part.head,
    });
    await pipeline(createReadStream(join(this.files, piece.path)), res).catch((e) => {
      if (e.code !== 'ERR_STREAM_PREMATURE_CLOSE') this.log(`part ${name} of talk ${id} was not read: ${e.message}`);
    });
  }

  private foldAt(talk: TalkRow, name: string, query: URLSearchParams): number | null {
    if (name !== talk.deck) return null;
    const upto = this.numberAt(talk.id, query.get('upto'));
    if (upto < talk.upto || this.one('SELECT n FROM changes WHERE talk = ? AND n > ? AND base < ?', talk.id, upto, upto)) throw changed();
    return upto;
  }

  private async orDropped<T>(id: string, query: URLSearchParams, work: () => T | Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (e) {
      const file = query.get('file');
      if (file && query.has('upto') && e instanceof Refusal && ['changed', 'unknown'].includes(e.code))
        this.together(() => {
          const talk = this.one<OwnedTalk>('SELECT id, owner FROM talks WHERE id = ?', id)!;
          if (!this.isInUse(id, file)) this.charge(talk.owner, -this.removeFile(talk, file));
        });
      throw e;
    }
  }

  private isInUse(talk: string, file: string): boolean {
    return this.one('SELECT id FROM parts WHERE talk = ? AND file = ?', talk, file) !== undefined;
  }

  private uploadOf(account: AccountRow, id: string, name: string, query: URLSearchParams): Upload {
    const file = matching(query.get('file'), ID);
    const talk = this.one('SELECT id FROM talks WHERE id = ?', id) ? this.access(account, id, 'edit') : null;
    if (!talk) this.notErased(account, id);
    const of = talk ?? { id, owner: account.id };
    const before = this.partOf(id, name)?.file;
    if (talk?.deck === name && before !== file && !query.has('upto')) throw taken();
    if (talk && before !== file) this.foldAt(talk, name, query);
    const pieces = this.filePieces(of, file);
    if (query.has('i') && numberOf(query.get('i')) === pieces.length && this.isInUse(id, file)) throw changed();
    return {
      owner: of.owner,
      file,
      n: pieces.length,
      stored: pieces.reduce((sum, { size }) => sum + size, 0),
      replaced: before ? countedFile(this.filePieces(of, before)) : 0,
    };
  }

  private async piece(req: IncomingMessage, account: AccountRow, id: string, name: string, query: URLSearchParams): Promise<{ n: number }> {
    const i = numberOf(query.get('i'));
    const size = lengthOf(req, BOX_MAX);
    const whole = numberOf(query.get('size') ?? '0');
    if (!size) throw invalid();
    const { owner, n, stored, replaced } = this.uploadOf(account, id, name, query);
    if (i !== n) return { n };
    this.fits(owner, counted(Math.max(size, whole - stored)), replaced);
    const path = randomBytes(16).toString('hex');
    let kept = false;
    try {
      const handle = await open(join(this.files, path), 'wx', 0o600);
      try {
        await handle.writeFile(req);
        await handle.sync();
      } finally {
        await handle.close();
      }
      return this.together(() => {
        const { owner, file, n, replaced } = this.uploadOf(account, id, name, query);
        if (i !== n) return { n };
        this.charge(owner, counted(size), replaced);
        this.all('INSERT INTO pieces (talk, file, i, owner, path, size, time) VALUES (?, ?, ?, ?, ?, ?, ?)', id, file, i, owner, path, size, Date.now());
        kept = true;
        return { n: n + 1 };
      });
    } finally {
      if (!kept) rmSync(join(this.files, path), { force: true });
    }
  }

  private write(req: IncomingMessage, account: AccountRow, id: string, name: string, query: URLSearchParams): PartInfo {
    const file = query.has('file') ? matching(query.get('file'), ID) : null;
    return this.together(() => {
      const talk = this.access(account, id, 'edit');
      const before = this.partOf(id, name);
      if (before && before.file === file) return partInfo(before);
      if ((before?.version ?? '') !== (query.get('was') ?? '')) throw changed();
      const upto = this.foldAt(talk, name, query);
      if (upto !== null) {
        const folded = this.all<{ size: number }>('DELETE FROM changes WHERE talk = ? AND n <= ? RETURNING length(box) AS size', id, talk.upto);
        this.all('UPDATE talks SET oldest = upto, upto = ? WHERE id = ?', upto, id);
        this.charge(talk.owner, -folded.reduce((sum, { size }) => sum + size + ROW_BYTES, 0));
      }
      return this.putPart(req, account, talk, name, file, before);
    });
  }

  private putPart(req: IncomingMessage, account: AccountRow, talk: OwnedTalk, name: string, file: string | null, before?: PartRow): PartInfo {
    const head = matching(req.headers[HEAD], SEALED);
    this.writtenIn(Buffer.from(head, 'base64url')[0], talk.id);
    if (file && !this.filePieces(talk, file).length) throw new Refusal(409, 'missing', 'this file was not uploaded');
    const freed = before ? before.head.length + ROW_BYTES + (before.file ? this.removeFile(talk, before.file) : 0) : 0;
    this.charge(talk.owner, head.length + ROW_BYTES - freed);
    const { n, version, time } = this.next(talk.id);
    this.all(
      'INSERT OR REPLACE INTO parts (talk, id, n, version, account, time, head, file) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      talk.id,
      name,
      n,
      version,
      account.id,
      time,
      head,
      file,
    );
    return { id: name, version, account: account.id, time };
  }

  private share(req: IncomingMessage, account: AccountRow, id: string, person: number, role: string | null): Record<string, never> {
    const talk = this.access(account, id, 'own');
    const key = matching(req.headers[KEY], SEALED);
    if (role !== 'editor' && role !== 'viewer') throw invalid();
    if (person === talk.owner) throw new Refusal(409, 'owner', 'the owner of a talk keeps this role');
    if (!this.one('SELECT id FROM accounts WHERE id = ?', person)) throw notFound();
    this.together(() => {
      this.charge(talk.owner, key.length + ROW_BYTES - this.removeShare(id, person));
      this.all('INSERT INTO shares (talk, account, role, key) VALUES (?, ?, ?, ?)', id, person, role, key);
    });
    return {};
  }

  private unshare(account: AccountRow, id: string, person: number): Record<string, never> {
    const talk = this.access(account, id, 'own');
    if (person === talk.owner) throw new Refusal(409, 'owner', 'the owner of a talk keeps this role');
    this.together(() => this.charge(talk.owner, -this.removeShare(id, person)));
    return {};
  }

  private removeShare(talk: string, person: number): number {
    const share = this.one<{ key: string }>('DELETE FROM shares WHERE talk = ? AND account = ? RETURNING key', talk, person);
    return share ? share.key.length + ROW_BYTES : 0;
  }
}

const infoOf = ({ id, login, name, avatar_url, email, used, max, public_key }: AccountRow): AccountInfo => ({
  id,
  login,
  name,
  avatarUrl: avatar_url,
  email,
  used,
  limit: max,
  publicKey: public_key,
});

const partInfo = ({ id, version, account, time }: PartRow): PartInfo => ({ id, version, account, time });
