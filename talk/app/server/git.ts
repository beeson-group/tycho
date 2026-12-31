import { execFile } from 'node:child_process';
import { createSign, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { personIdOf } from '../../src/edit/people.ts';
import type { ProjectSession } from '../../src/edit/project.ts';
import type { ServerConfig } from './config.ts';
import type { ProjectPool } from './pool.ts';
import { editablePath, forgetCreatedTree, untouchedCreatedFiles } from './files.ts';
import type { ScheduledBackup, UserRecord } from './store.ts';
import { themeVersionOf } from './themes.ts';

const execFileAsync = promisify(execFile);

const GIT_IGNORE_LINES = ['.session/', '.slides-sync/', '.DS_Store'];
const RESERVED = ['.session', '.slides-sync'];
const REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const WRITE_ROLES = new Set(['admin', 'maintain', 'write']);
const READ_ROLES = new Set([...WRITE_ROLES, 'triage', 'read']);
const ENV_KEYS = ['PATH', 'Path', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'SystemRoot', 'USERPROFILE', 'LANG', 'LC_ALL'];
export const BOT_NAME = 'tycho.talk Auto-Backup';
export const BOT_EMAIL = 'tycho-talk-bot@users.noreply.github.com';
const API_VERSION = '2022-11-28';

export type GitFileStatus = { path: string; status: string };

export type GitStatusInfo = {
  initialized: boolean;
  branch: string;
  remote: string | null;
  dirty: boolean;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
};

export type GitCommitEntry = { hash: string; authorName: string; date: string; subject: string };

export type GitPullResult = {
  status: 'up-to-date' | 'fast-forward' | 'merged' | 'conflict-branch' | 'no-remote';
  branch: string;
  sha?: string;
  conflictBranch?: string;
  conflictBranchPushed?: boolean;
  pushError?: string;
  themeVersion?: string;
  message: string;
};

export type CoAuthor = { name: string; email: string };

export type Member = { userId: string; login: string; name: string };

export class GitError extends Error {
  readonly status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.status = status;
  }
}

export function redact(text: string): string {
  return text
    .replace(/x-access-token:[^@\s'"]+/gi, 'x-access-token:***')
    .replace(/\bgh[opsur]_[A-Za-z0-9_]{10,}/g, '***')
    .replace(/(authorization:\s*(?:basic|bearer|token)\s+)[A-Za-z0-9+/=._-]+/gi, '$1***');
}

export function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ENV_KEYS) if (process.env[key] !== undefined) env[key] = process.env[key];
  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: BOT_NAME,
    GIT_AUTHOR_EMAIL: BOT_EMAIL,
    GIT_COMMITTER_NAME: BOT_NAME,
    GIT_COMMITTER_EMAIL: BOT_EMAIL,
    ...extra,
  };
}

const identity = (name: string, email: string): Record<string, string> => ({
  GIT_AUTHOR_NAME: name,
  GIT_AUTHOR_EMAIL: email,
  GIT_COMMITTER_NAME: name,
  GIT_COMMITTER_EMAIL: email,
});

async function runGit(cwd: string, args: string[], extra: Record<string, string> = {}): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync('git', args, { cwd, env: gitEnv(extra), maxBuffer: 16 * 1024 * 1024 });
  } catch (e) {
    const err = e as Error & { code?: number | string; stderr?: string };
    const detail = err.stderr?.trim() || err.message;
    const wrapped = new GitError(redact(`git ${args[0]} failed: ${detail}`));
    Object.assign(wrapped, { code: err.code });
    throw wrapped;
  }
}

const exitCode = (e: unknown): number | string | undefined => (e as { code?: number | string }).code;

const locks = new Map<string, Promise<void>>();

export async function withGitLock<T>(projectId: string, work: () => Promise<T>): Promise<T> {
  const before = locks.get(projectId) ?? Promise.resolve();
  const run = before.then(work);
  const settled = run.then(
    () => {},
    () => {},
  );
  locks.set(projectId, settled);
  try {
    return await run;
  } finally {
    if (locks.get(projectId) === settled) locks.delete(projectId);
  }
}

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function createAppJwt(appId: string, privateKeyPem: string, nowSec = Math.floor(Date.now() / 1000)): string {
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const payload = base64Url(JSON.stringify({ iat: nowSec - 60, exp: nowSec + 540, iss: appId }));
  const signer = createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  const sig = signer.sign(privateKeyPem);
  return `${header}.${payload}.${base64Url(sig)}`;
}

const apiHeaders = (authorization: string): Record<string, string> => ({
  Authorization: authorization,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': API_VERSION,
  'User-Agent': 'tycho-talk-server',
});

export async function mintInstallationToken(config: ServerConfig, repoSlug: string): Promise<string | null> {
  if (!config.githubAppId || !config.githubAppPrivateKey || !REPO_SLUG.test(repoSlug)) return null;
  const cached = tokenCache.get(repoSlug);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const headers = apiHeaders(`Bearer ${createAppJwt(config.githubAppId, config.githubAppPrivateKey)}`);
  let installationId = config.githubAppInstallationId;
  if (!installationId) {
    const instRes = await fetch(`${config.githubApiBase}/repos/${repoSlug}/installation`, { headers });
    if (!instRes.ok) throw new GitError(`the GitHub App is not installed on ${repoSlug} (${instRes.status})`, 400);
    const inst = (await instRes.json()) as { id?: number };
    if (!inst.id) throw new GitError(`GitHub did not name the installation of the app on ${repoSlug}`, 502);
    installationId = String(inst.id);
  }
  const tokRes = await fetch(`${config.githubApiBase}/app/installations/${installationId}/access_tokens`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ repositories: [repoSlug.split('/')[1]] }),
  });
  if (!tokRes.ok) throw new GitError(`GitHub did not give the app a token (${tokRes.status})`, 502);
  const data = (await tokRes.json()) as { token?: string; expires_at?: string };
  if (!data.token) throw new GitError('GitHub gave the app no token', 502);
  const expiresAt = data.expires_at ? Date.parse(data.expires_at) : Date.now() + 30 * 60_000;
  tokenCache.set(repoSlug, { token: data.token, expiresAt });
  return data.token;
}

export type RepoPermission = (config: ServerConfig, repo: string, login: string) => Promise<string>;

async function collaboratorPermission(config: ServerConfig, repo: string, login: string): Promise<string> {
  const token = await mintInstallationToken(config, repo);
  if (!token) throw new GitError('the GitHub App is not set up, so access to the repository cannot be checked', 400);
  const res = await fetch(`${config.githubApiBase}/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, { headers: apiHeaders(`Bearer ${token}`) });
  if (res.status === 403 || res.status === 404) return 'none';
  if (!res.ok) throw new GitError(`GitHub could not check access to ${repo} (${res.status})`, 502);
  const data = (await res.json()) as { permission?: string; role_name?: string };
  return String(data.permission || data.role_name || 'none').toLowerCase();
}

export const githubHooks: { permission: RepoPermission } = { permission: collaboratorPermission };

export type GitActor = { login: string; role: string; self?: boolean };

type Access = 'read' | 'write';

const missingAccess = (repo: string, user: GitActor, access: Access, use: string) =>
  new GitError(`${user.self === false ? `${user.login} needs` : 'you need'} ${access} access to ${repo} ${use}`, 403);

async function accessOf(config: ServerConfig, repo: string, user: GitActor): Promise<Access | null> {
  if (user.role === 'admin') return 'write';
  const owner = repo.split('/')[0].toLowerCase();
  const orgs = config.githubAllowedOrgs.length ? config.githubAllowedOrgs : config.githubOrg ? [config.githubOrg] : [];
  const allowed = new Set([...orgs, user.login].map((o) => o.toLowerCase()));
  if (!allowed.has(owner)) throw new GitError(`repositories of ${owner} cannot be linked on this server`, 403);
  const level = await githubHooks.permission(config, repo, user.login);
  return WRITE_ROLES.has(level) ? 'write' : READ_ROLES.has(level) ? 'read' : null;
}

export async function authorizeRepoLink(config: ServerConfig, repo: string, user: GitActor): Promise<void> {
  if ((await accessOf(config, repo, user)) !== 'write') throw missingAccess(repo, user, 'write', 'to link it');
}

async function authorizeRepoUse(config: ServerConfig, repo: string, actor: GitActor | null, need: Access, use: string): Promise<Access> {
  if (!REPO_SLUG.test(repo)) return 'write';
  if (!actor) throw new GitError(`the project has no owner who could have ${need} access to ${repo}`, 403);
  const access = await accessOf(config, repo, actor);
  if (!access || (need === 'write' && access !== 'write')) throw missingAccess(repo, actor, need, use);
  return access;
}

export function validateRepoInput(repo: string, allowLocal: boolean): { normalized: string; isLocal: boolean } {
  const trimmed = repo.trim();
  if (!trimmed || trimmed.startsWith('-')) throw new GitError('invalid repository identifier', 400);
  if (REPO_SLUG.test(trimmed) && !trimmed.includes('..')) return { normalized: trimmed, isLocal: false };
  if (allowLocal && isAbsolute(trimmed)) return { normalized: trimmed, isLocal: true };
  throw new GitError('repository must be owner/name', 400);
}

export async function validateBranchName(branch: string): Promise<string> {
  const b = branch.trim() || 'main';
  if (b === 'HEAD' || b.startsWith('-') || b.includes('@{') || b.length > 200) throw new GitError('invalid branch name', 400);
  const checked = await runGit(tmpdir(), ['check-ref-format', '--branch', b]).then(
    (r) => r.stdout.trim(),
    () => null,
  );
  if (checked !== b) throw new GitError('invalid branch name', 400);
  return b;
}

function remoteUrlFor(config: ServerConfig, repo: string): string {
  const parsed = validateRepoInput(repo, config.allowLocalGitRemotes);
  return parsed.isLocal ? parsed.normalized : `${config.githubHost}/${parsed.normalized}.git`;
}

async function transportEnv(dir: string, config: ServerConfig, repo: string, extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const expected = remoteUrlFor(config, repo);
  const actual = await runGit(dir, ['remote', 'get-url', 'origin']).then(
    (r) => r.stdout.trim(),
    () => null,
  );
  if (actual !== expected) throw new GitError('the remote of this project does not match its link, link the repository again', 409);
  const env: Record<string, string> = { ...extra };
  if (REPO_SLUG.test(repo)) {
    const token = await mintInstallationToken(config, repo);
    if (token) {
      const basic = Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64');
      env.GIT_CONFIG_COUNT = '1';
      env.GIT_CONFIG_KEY_0 = `http.${config.githubHost}/.extraheader`;
      env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${basic}`;
    }
  }
  return env;
}

export function ensureProjectGitignore(dir: string): void {
  const file = join(dir, '.gitignore');
  const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const lines = existing.split(/\r?\n/).map((l) => l.trim());
  const missing = GIT_IGNORE_LINES.filter((entry) => !lines.includes(entry));
  if (!missing.length) return;
  const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing;
  writeFileSync(file, `${prefix}${missing.join('\n')}\n`, 'utf8');
}

const reserved = (path: string): boolean => {
  const lower = path.toLowerCase();
  return RESERVED.some((r) => lower === r || lower.startsWith(`${r}/`));
};

export async function unsafeEntries(dir: string, ref: string): Promise<string[]> {
  const out = (await runGit(dir, ['ls-tree', '-r', '-z', '--full-tree', ref])).stdout;
  const bad: string[] = [];
  let hasDeck = false;
  for (const entry of out.split('\0')) {
    if (!entry) continue;
    const tab = entry.indexOf('\t');
    const mode = entry.slice(0, entry.indexOf(' '));
    const path = entry.slice(tab + 1);
    if (mode === '120000') bad.push(`${path} (a link)`);
    else if (mode === '160000') bad.push(`${path} (a submodule)`);
    else if (reserved(path)) bad.push(`${path} (reserved for the server)`);
    else if (path === 'index.html' && (mode === '100644' || mode === '100755')) hasDeck = true;
  }
  if (!hasDeck && !bad.some((e) => e.startsWith('index.html '))) bad.push('index.html (missing regular file)');
  return bad;
}

async function assertSafeTree(dir: string, ref: string): Promise<void> {
  const bad = await unsafeEntries(dir, ref);
  if (bad.length) {
    const shown = bad.slice(0, 5).join(', ');
    throw new GitError(`the remote branch was not taken, since it contains ${shown}${bad.length > 5 ? `, and ${bad.length - 5} more` : ''}`, 422);
  }
}

export async function linkGitRepo(dir: string, config: ServerConfig, repo: string, branch = 'main'): Promise<{ repo: string; branch: string }> {
  const url = remoteUrlFor(config, repo);
  const safeBranch = await validateBranchName(branch);
  ensureProjectGitignore(dir);
  if (!existsSync(join(dir, '.git'))) await runGit(dir, ['init', '-b', safeBranch]);
  const remotes = await runGit(dir, ['remote']).then(
    (r) => r.stdout.split(/\r?\n/).filter(Boolean),
    () => [] as string[],
  );
  if (remotes.includes('origin')) {
    const before = await runGit(dir, ['remote', 'get-url', 'origin']).then((r) => r.stdout.trim());
    if (before !== url) await dropRemoteRefs(dir);
    await runGit(dir, ['remote', 'set-url', 'origin', url]);
  } else {
    await runGit(dir, ['remote', 'add', 'origin', url]);
  }
  const head = await runGit(dir, ['rev-parse', '--verify', '-q', 'HEAD']).then(
    (r) => r.stdout.trim(),
    () => '',
  );
  if (head && (await fetchBranch(dir, config, repo, safeBranch).catch(() => false)) && !(await related(dir, head, `refs/remotes/origin/${safeBranch}`))) {
    throw unrelatedHistory(safeBranch);
  }
  return { repo: repo.trim(), branch: safeBranch };
}

const unrelatedHistory = (branch: string) =>
  new GitError(`the history of branch ${branch} is unrelated to the history of this project, link an empty repository or a branch that does not exist yet, or pull a branch with an index.html into a new project`, 409);

const related = (dir: string, a: string, b: string): Promise<boolean> =>
  runGit(dir, ['merge-base', a, b]).then(
    () => true,
    () => false,
  );

const remoteRefs = (dir: string, format: string): Promise<string[]> =>
  runGit(dir, ['for-each-ref', `--format=${format}`, 'refs/remotes/origin']).then(
    (r) => r.stdout.split(/\r?\n/).filter(Boolean),
    () => [] as string[],
  );

async function dropRemoteRefs(dir: string): Promise<void> {
  for (const ref of await remoteRefs(dir, '%(refname)')) await runGit(dir, ['update-ref', '-d', ref]).catch(() => {});
}

export async function unlinkGitRepo(dir: string): Promise<void> {
  if (!existsSync(join(dir, '.git'))) return;
  await runGit(dir, ['remote', 'remove', 'origin']).catch((e) => {
    if (exitCode(e) !== 2) throw e;
  });
  await dropRemoteRefs(dir);
}

const originUrl = (dir: string): Promise<string | null> =>
  runGit(dir, ['remote', 'get-url', 'origin']).then(
    (r) => r.stdout.trim(),
    () => null,
  );

export async function withRemoteRollback<T>(dir: string, work: () => Promise<T>): Promise<T> {
  const git = existsSync(join(dir, '.git'));
  const url = git ? await originUrl(dir) : null;
  const refs = git ? await remoteRefs(dir, '%(refname) %(objectname)') : [];
  try {
    return await work();
  } catch (e) {
    await (async () => {
      if (!existsSync(join(dir, '.git'))) return;
      const now = await originUrl(dir);
      if (now !== url) await runGit(dir, url === null ? ['remote', 'remove', 'origin'] : ['remote', now === null ? 'add' : 'set-url', 'origin', url]);
      await dropRemoteRefs(dir);
      for (const ref of refs) await runGit(dir, ['update-ref', ...ref.split(' ')]);
    })().catch(() => {});
    throw e;
  }
}

const PATH_FIELD: Record<string, number> = { 1: 8, 2: 9, u: 10 };

export async function gitStatus(dir: string, linkedBranch = 'main'): Promise<GitStatusInfo> {
  if (!existsSync(join(dir, '.git'))) {
    return { initialized: false, branch: linkedBranch, remote: null, dirty: false, ahead: 0, behind: 0, files: [] };
  }
  const [remote, porcelain] = await Promise.all([originUrl(dir), runGit(dir, ['status', '--porcelain=v2', '--branch', '-z', '-uall']).then((r) => r.stdout)]);
  let branch = linkedBranch;
  let born = true;
  let upstream = '';
  let counts: { ahead: number; behind: number } | null = null;
  const files: GitFileStatus[] = [];
  const records = porcelain.split('\0');
  for (let i = 0; i < records.length; i++) {
    const fields = records[i].split(' ');
    const [kind, key, value] = fields;
    if (kind === '#') {
      if (key === 'branch.oid') born = value !== '(initial)';
      else if (key === 'branch.head' && value !== '(detached)') branch = value;
      else if (key === 'branch.upstream') upstream = value;
      else if (key === 'branch.ab') counts = { ahead: Number(value), behind: -Number(fields[3]) };
    } else if (kind === '?') files.push({ status: '??', path: records[i].slice(2) });
    else if (kind in PATH_FIELD) {
      files.push({ status: key.replaceAll('.', ''), path: fields.slice(PATH_FIELD[kind]).join(' ') });
      if (kind === '2') i++;
    }
  }
  const { ahead, behind } = !born ? { ahead: 0, behind: 0 } : counts && upstream === `origin/${linkedBranch}` ? counts : await aheadBehind(dir, linkedBranch);
  return { initialized: true, branch, remote, dirty: files.length > 0, ahead, behind, files };
}

async function aheadBehind(dir: string, linkedBranch: string): Promise<{ ahead: number; behind: number }> {
  const tracking = `refs/remotes/origin/${linkedBranch}`;
  const known = await runGit(dir, ['rev-parse', '--verify', '-q', tracking]).then(
    () => true,
    () => false,
  );
  if (!known) {
    const count = await runGit(dir, ['rev-list', '--count', 'HEAD']).then((r) => Number(r.stdout.trim()));
    return { ahead: Number.isFinite(count) ? count : 0, behind: 0 };
  }
  const counts = await runGit(dir, ['rev-list', '--left-right', '--count', `HEAD...${tracking}`]).then((r) => r.stdout.trim());
  const [a, b] = counts.split(/\s+/).map(Number);
  return { ahead: Number.isFinite(a) ? a : 0, behind: Number.isFinite(b) ? b : 0 };
}

export async function gitDiff(dir: string): Promise<{ diff: string; truncated: boolean }> {
  if (!existsSync(join(dir, '.git'))) return { diff: '', truncated: false };
  const shown = ['--', '.', ':(exclude)project.json', ':(exclude)tex.js'];
  const tracked = await runGit(dir, ['diff', 'HEAD', ...shown]).then(
    (r) => r.stdout,
    () =>
      runGit(dir, ['diff', '4b825dc642cb6eb9a060e54bf8d69288fbee4904', ...shown]).then(
        (r) => r.stdout,
        () => '',
      ),
  );
  const untracked = await runGit(dir, ['ls-files', '--others', '--exclude-standard', ...shown]).then(
    (r) => r.stdout.split(/\r?\n/).filter(Boolean),
    () => [] as string[],
  );
  const extra = untracked.length ? `\nUntracked files:\n${untracked.map((f) => `+ ${f}`).join('\n')}\n` : '';
  const combined = `${tracked}${extra}`.trim();
  const MAX = 256 * 1024;
  if (combined.length > MAX) return { diff: combined.slice(0, MAX), truncated: true };
  return { diff: combined, truncated: false };
}

export async function gitLog(dir: string, limit = 30): Promise<GitCommitEntry[]> {
  if (!existsSync(join(dir, '.git'))) return [];
  const cap = Math.max(1, Math.min(100, Math.floor(limit)));
  const out = await runGit(dir, ['log', '-n', String(cap), '--pretty=format:%H%x1f%an%x1f%aI%x1f%s%x1e']).then(
    (r) => r.stdout,
    () => '',
  );
  return out
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [hash, authorName, date, subject] = entry.split('\x1f');
      return { hash, authorName, date, subject };
    });
}

export function userGitEmail(user: { login: string }): string {
  return `${user.login}@users.noreply.github.com`;
}

type Cursor = { lines: number; version: string | null; open: string[] };

const metaPath = (dir: string) => join(dir, '.session', 'git-meta.json');

function readCursor(dir: string): Cursor | null {
  try {
    const raw = JSON.parse(readFileSync(metaPath(dir), 'utf8'));
    if (typeof raw?.lines !== 'number' || !Array.isArray(raw.open)) return null;
    return { lines: raw.lines, version: typeof raw.version === 'string' ? raw.version : null, open: raw.open.filter((a: unknown) => typeof a === 'string') };
  } catch {
    return null;
  }
}

type Entry = { kind: 'version'; id: string | null; authors: string[] } | { kind: 'open'; author: string } | { kind: 'other' };

function historyEntries(dir: string): Entry[] {
  const file = join(dir, '.session', 'history.jsonl');
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines.map((line) => {
    try {
      const e = JSON.parse(line);
      if (e.kind === 'version') return { kind: 'version', id: typeof e.id === 'string' ? e.id : null, authors: Array.isArray(e.authors) ? e.authors.filter((a: unknown) => typeof a === 'string') : [] };
      if (e.kind === 'open' && typeof e.author === 'string') return { kind: 'open', author: e.author };
    } catch {}
    return { kind: 'other' };
  });
}

function cursorOf(entries: Entry[]): Cursor {
  let version: string | null = null;
  let open: string[] = [];
  for (const e of entries) {
    if (e.kind === 'version') {
      version = e.id;
      open = [];
    } else if (e.kind === 'open') open.push(e.author);
  }
  return { lines: entries.length, version, open };
}

function lastVersionWithin(entries: Entry[], count: number): string | null {
  for (let i = Math.min(count, entries.length) - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.kind === 'version') return e.id;
  }
  return null;
}

export function changedPeople(dir: string, entries = historyEntries(dir)): string[] {
  const cursor = readCursor(dir);
  const people = new Set<string>();
  if (cursor && entries.length >= cursor.lines && lastVersionWithin(entries, cursor.lines) === cursor.version) {
    const before = new Set(cursor.open);
    let first = true;
    for (const e of entries.slice(cursor.lines)) {
      if (e.kind === 'open') people.add(e.author);
      else if (e.kind === 'version') {
        for (const a of e.authors) if (!first || !before.has(a)) people.add(a);
        first = false;
      }
    }
    return [...people];
  }
  const at = cursor?.version ? entries.findIndex((e) => e.kind === 'version' && e.id === cursor.version) : -1;
  for (const e of entries.slice(at + 1)) {
    if (e.kind === 'open') people.add(e.author);
    else if (e.kind === 'version') for (const a of e.authors) people.add(a);
  }
  return [...people];
}

export function recordCommitCursor(dir: string, cursor = cursorOf(historyEntries(dir))): void {
  mkdirSync(join(dir, '.session'), { recursive: true });
  const tmp = `${metaPath(dir)}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(cursor)}\n`);
  renameSync(tmp, metaPath(dir));
}

export function collectCoAuthors(dir: string, primaryUserId: string | null, members: Member[], entries = historyEntries(dir)): CoAuthor[] {
  const byPerson = new Map(members.map((m) => [personIdOf(m.userId), m]));
  const primary = primaryUserId ? personIdOf(primaryUserId) : null;
  const found = new Map<string, CoAuthor>();
  for (const pid of changedPeople(dir, entries)) {
    if (pid === primary || pid === 'file') continue;
    const member = byPerson.get(pid);
    if (member && !found.has(member.userId)) found.set(member.userId, { name: member.name || member.login, email: userGitEmail(member) });
  }
  return [...found.values()];
}

async function stageAllowed(dir: string): Promise<void> {
  await runGit(dir, ['add', '-A']);
  await runGit(dir, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...RESERVED]);
  const index = (await runGit(dir, ['ls-files', '-s', '-z'])).stdout;
  const bad: string[] = [];
  for (const entry of index.split('\0')) {
    if (!entry) continue;
    const mode = entry.slice(0, entry.indexOf(' '));
    const path = entry.slice(entry.indexOf('\t') + 1);
    if (mode === '120000' || mode === '160000' || reserved(path)) bad.push(path);
  }
  if (bad.length) {
    await runGit(dir, ['reset', '-q']).catch(() => {});
    throw new GitError(`nothing was committed, since these files cannot be tracked: ${bad.slice(0, 5).join(', ')}`, 422);
  }
}

export async function flushSession(session: ProjectSession | undefined): Promise<void> {
  if (!session) return;
  if (!(await session.disk.flush())) throw new GitError('the deck could not be written to disk, so git was left as it was', 503);
  session.history.flush();
}

function deckOnDisk(dir: string): Buffer | null {
  const file = join(dir, 'index.html');
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file) : null;
}

async function stageDeckSnapshot(dir: string, bytes: Buffer): Promise<void> {
  const tmp = join(dir, '.session', `git-deck.${randomBytes(6).toString('hex')}.tmp`);
  mkdirSync(join(dir, '.session'), { recursive: true });
  writeFileSync(tmp, bytes);
  try {
    const blob = (await runGit(dir, ['hash-object', '-w', '--path=index.html', '--', tmp])).stdout.trim();
    const listed = (await runGit(dir, ['ls-files', '-s', '--', 'index.html'])).stdout;
    const mode = listed.slice(0, listed.indexOf(' ')) || '100644';
    await runGit(dir, ['update-index', '--add', '--cacheinfo', `${mode},${blob},index.html`]);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export async function gitCommit(
  dir: string,
  options: {
    message: string;
    authorName: string;
    authorEmail: string;
    coAuthors?: CoAuthor[];
    primaryUserId?: string | null;
    members?: Member[];
    session?: ProjectSession;
  },
): Promise<{ committed: boolean; sha: string | null; message: string; coAuthors: CoAuthor[] }> {
  await flushSession(options.session);
  const session = options.session;
  const deck = session ? Buffer.from(session.disk.bom ? `\ufeff${session.authority.text}` : session.authority.text, 'utf8') : deckOnDisk(dir);
  const entries = historyEntries(dir);
  const nextCursor = cursorOf(entries);
  const coAuthors = options.coAuthors ?? (options.members ? collectCoAuthors(dir, options.primaryUserId ?? null, options.members, entries) : []);
  ensureProjectGitignore(dir);
  if (!existsSync(join(dir, '.git'))) await runGit(dir, ['init', '-b', 'main']);
  await stageAllowed(dir);
  if (deck) await stageDeckSnapshot(dir, deck);
  const staged = (await runGit(dir, ['diff', '--cached', '--name-only'])).stdout.trim();
  if (!staged) {
    const sha = await runGit(dir, ['rev-parse', '--verify', '-q', 'HEAD']).then(
      (r) => r.stdout.trim(),
      () => null,
    );
    return { committed: false, sha, message: 'Nothing to commit', coAuthors: [] };
  }
  const subject = options.message.trim() || `Update slides (${new Date().toISOString().slice(0, 16).replace('T', ' ')})`;
  const trailers = coAuthors.map((c) => `Co-authored-by: ${c.name} <${c.email}>`);
  const fullMessage = trailers.length ? `${subject}\n\n${trailers.join('\n')}` : subject;
  await runGit(dir, ['commit', '-q', '-m', fullMessage], identity(options.authorName, options.authorEmail));
  recordCommitCursor(dir, nextCursor);
  const sha = (await runGit(dir, ['rev-parse', 'HEAD'])).stdout.trim();
  return { committed: true, sha, message: subject, coAuthors };
}

export async function gitPush(
  dir: string,
  config: ServerConfig,
  repo: string,
  branch: string,
  actor: GitActor | null,
): Promise<{ branch: string; sha: string }> {
  await authorizeRepoUse(config, repo, actor, 'write', 'to push to it');
  const safeBranch = await validateBranchName(branch);
  const env = await transportEnv(dir, config, repo);
  await runGit(dir, ['push', 'origin', `HEAD:refs/heads/${safeBranch}`], env);
  await runGit(dir, ['update-ref', `refs/remotes/origin/${safeBranch}`, 'HEAD']);
  const sha = (await runGit(dir, ['rev-parse', 'HEAD'])).stdout.trim();
  return { branch: safeBranch, sha };
}

export async function gitHead(dir: string): Promise<string | null> {
  if (!existsSync(join(dir, '.git'))) return null;
  return runGit(dir, ['rev-parse', '--verify', '-q', 'HEAD']).then(
    (r) => r.stdout.trim() || null,
    () => null,
  );
}

export async function gitOfflineBranch(
  dir: string,
  config: ServerConfig,
  options: {
    repo: string;
    linkedBranch: string;
    branch: string;
    start: string;
    files: { path: string; bytes: Buffer }[];
    authorName: string;
    authorEmail: string;
    primaryUserId?: string | null;
    members?: Member[];
    session?: ProjectSession;
    actor: GitActor | null;
  },
): Promise<{ branch: string; sha: string; start: string }> {
  await authorizeRepoUse(config, options.repo, options.actor, 'write', 'to push to it');
  const branch = await validateBranchName(options.branch);
  if (branch === options.linkedBranch) throw new GitError(`the offline edits go on a new branch, not on ${branch}, which the app pulls`, 400);
  const head = await gitHead(dir);
  const known =
    !!head &&
    /^[0-9a-f]{40,64}$/.test(options.start) &&
    (await runGit(dir, ['merge-base', '--is-ancestor', options.start, head]).then(
      () => true,
      () => false,
    ));
  if (!known) throw new GitError('the commit that the offline copy started from is not in the history of the project', 409);
  for (const f of options.files) {
    if (editablePath(f.path) !== f.path) throw new GitError(`refusing the path ${JSON.stringify(f.path)}`, 422);
  }
  await gitCommit(dir, { ...options, message: `Save the edits of the app before the offline edits of ${options.authorName}` });
  try {
    await gitPush(dir, config, options.repo, options.linkedBranch, options.actor);
  } catch {
    throw new GitError(`the edits of the app could not be pushed to ${options.linkedBranch} of ${options.repo} first. Press Pull and Push in the Git drawer of the app, then run tycho-talk sync again`, 412);
  }
  const scratch = join(dir, '.git', `slides-offline-${randomBytes(6).toString('hex')}`);
  const env = { GIT_INDEX_FILE: `${scratch}.index` };
  try {
    await runGit(dir, ['read-tree', options.start], env);
    for (const f of options.files) {
      await writeFile(`${scratch}.blob`, f.bytes);
      const blob = (await runGit(dir, ['hash-object', '-w', '--no-filters', '--', `${scratch}.blob`])).stdout.trim();
      await runGit(dir, ['update-index', '--add', '--cacheinfo', `100644,${blob},${f.path}`], env);
    }
    const tree = (await runGit(dir, ['write-tree'], env)).stdout.trim();
    const sha = (await runGit(dir, ['commit-tree', tree, '-p', options.start, '-m', `Offline edits of ${options.authorName}`], identity(options.authorName, options.authorEmail))).stdout.trim();
    const transport = await transportEnv(dir, config, options.repo);
    try {
      await runGit(dir, ['push', `--force-with-lease=refs/heads/${branch}:`, 'origin', `${sha}:refs/heads/${branch}`], transport);
    } catch (e) {
      if (/stale info|rejected|already exists/i.test((e as Error).message)) throw new GitError(`branch ${branch} exists on ${options.repo} already, choose another name`, 409);
      throw e;
    }
    return { branch, sha, start: options.start };
  } finally {
    await Promise.all([rm(`${scratch}.index`, { force: true }), rm(`${scratch}.blob`, { force: true })]);
  }
}

export async function gitFetch(dir: string, config: ServerConfig, repo: string, branch: string, actor: GitActor | null): Promise<boolean> {
  await authorizeRepoUse(config, repo, actor, 'read', 'to fetch from it');
  return fetchBranch(dir, config, repo, branch);
}

async function fetchBranch(dir: string, config: ServerConfig, repo: string, branch: string): Promise<boolean> {
  if (!existsSync(join(dir, '.git'))) return false;
  const safeBranch = await validateBranchName(branch);
  const env = await transportEnv(dir, config, repo);
  try {
    await runGit(dir, ['fetch', '--no-tags', 'origin', `+refs/heads/${safeBranch}:refs/remotes/origin/${safeBranch}`], env);
    return true;
  } catch (e) {
    if (!/couldn't find remote ref/i.test((e as Error).message)) throw e;
    await runGit(dir, ['update-ref', '-d', `refs/remotes/origin/${safeBranch}`]);
    return false;
  }
}

async function freeConflictBranch(dir: string): Promise<string> {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  for (let attempt = 0; attempt < 5; attempt++) {
    const name = `slides-conflict-${stamp}-${randomBytes(6).toString('hex')}`;
    const taken = await runGit(dir, ['show-ref', '--verify', '-q', `refs/heads/${name}`]).then(
      () => true,
      () => false,
    );
    if (!taken) return name;
  }
  throw new GitError('no free name for a conflict branch was found', 500);
}

async function saveConflict(
  dir: string,
  sha: string,
  env: Record<string, string>,
  pushRefusal: string | null,
): Promise<{ conflictBranch: string; conflictBranchPushed: boolean; pushError?: string }> {
  const existing = (await runGit(dir, ['for-each-ref', '--points-at', sha, '--format=%(refname:short)', 'refs/heads/slides-conflict-*'])).stdout.split('\n')[0].trim();
  const conflictBranch = existing || (await freeConflictBranch(dir));
  if (!existing) await runGit(dir, ['branch', conflictBranch, sha]);
  if (pushRefusal) return { conflictBranch, conflictBranchPushed: false, pushError: pushRefusal };
  try {
    await runGit(dir, ['push', 'origin', `refs/heads/${conflictBranch}:refs/heads/${conflictBranch}`], env);
    return { conflictBranch, conflictBranchPushed: true };
  } catch (e) {
    return { conflictBranch, conflictBranchPushed: false, pushError: (e as Error).message };
  }
}

async function remoteThemePin(dir: string, config: ServerConfig, sha: string): Promise<string | null> {
  const text = await runGit(dir, ['show', `${sha}:project.json`]).then(
    (r) => r.stdout,
    () => null,
  );
  if (text === null) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text)?.themeVersion;
  } catch {
    throw new GitError('the remote branch was not taken, since its project.json cannot be read', 422);
  }
  if (raw === undefined) return null;
  const version = themeVersionOf(config, raw);
  if (!version) throw new GitError(`the remote branch was not taken, since it pins theme ${String(raw)}, which is not installed on this server`, 422);
  return version;
}

export async function gitPullSafe(
  dir: string,
  config: ServerConfig,
  options: {
    repo: string;
    branch: string;
    authorName: string;
    authorEmail: string;
    coAuthors?: CoAuthor[];
    primaryUserId?: string | null;
    members?: Member[];
    session?: ProjectSession;
    actor: GitActor | null;
  },
): Promise<GitPullResult> {
  const access = await authorizeRepoUse(config, options.repo, options.actor, 'read', 'to pull from it');
  const pushRefusal = access === 'write' || !options.actor ? null : missingAccess(options.repo, options.actor, 'write', 'to push to it').message;
  const safeBranch = await validateBranchName(options.branch);
  if (!existsSync(join(dir, '.git'))) return { status: 'no-remote', branch: safeBranch, message: 'Git repository is not initialized' };
  await flushSession(options.session);
  const env = await transportEnv(dir, config, options.repo, identity(options.authorName, options.authorEmail));
  if (!(await fetchBranch(dir, config, options.repo, safeBranch))) {
    return { status: 'up-to-date', branch: safeBranch, message: `Remote branch ${safeBranch} does not exist yet` };
  }
  const tracking = `refs/remotes/origin/${safeBranch}`;
  const remoteSha = (await runGit(dir, ['rev-parse', tracking])).stdout.trim();
  await assertSafeTree(dir, remoteSha);
  const localSha = await runGit(dir, ['rev-parse', '--verify', '-q', 'HEAD']).then(
    (r) => r.stdout.trim(),
    () => '',
  );
  const commitLocal = (message: string) =>
    gitCommit(dir, {
      message,
      authorName: options.authorName,
      authorEmail: options.authorEmail,
      coAuthors: options.coAuthors,
      primaryUserId: options.primaryUserId,
      members: options.members,
      session: options.session,
    });

  if (!localSha) {
    const created = untouchedCreatedFiles(dir);
    if (created) {
      const themeVersion = await remoteThemePin(dir, config, remoteSha);
      await runGit(dir, ['checkout', '-q', '-f', '-B', safeBranch, remoteSha], env);
      const tracked = new Set((await runGit(dir, ['ls-files', '-z'])).stdout.split('\0'));
      for (const path of created) if (path !== 'project.json' && !tracked.has(path)) rmSync(join(dir, path), { force: true });
      forgetCreatedTree(dir);
      if (options.session) await options.session.disk.nudge();
      return { status: 'fast-forward', branch: safeBranch, sha: remoteSha, ...(themeVersion ? { themeVersion } : {}), message: 'Imported the remote branch into the new project' };
    }
    const status = await gitStatus(dir, safeBranch);
    if (!status.dirty) {
      await runGit(dir, ['checkout', '-q', '-B', safeBranch, remoteSha], env);
      if (options.session) await options.session.disk.nudge();
      return { status: 'fast-forward', branch: safeBranch, sha: remoteSha, message: 'Checked out remote branch' };
    }
    const committed = await commitLocal('Save local slides before syncing remote');
    const saved = await saveConflict(dir, committed.sha!, env, pushRefusal);
    return {
      status: 'conflict-branch',
      branch: safeBranch,
      sha: committed.sha ?? undefined,
      ...saved,
      message: `The remote history differs from the local files, which were saved on branch ${saved.conflictBranch}.`,
    };
  }

  const isAncestor = (a: string, b: string) =>
    runGit(dir, ['merge-base', '--is-ancestor', a, b]).then(
      () => true,
      () => false,
    );
  if ((await gitStatus(dir, safeBranch)).dirty) await commitLocal('Save local edits before pull');
  for (let saves = 0, restored = false; ; ) {
    const headSha = (await runGit(dir, ['rev-parse', 'HEAD'])).stdout.trim();
    if (headSha === remoteSha) return { status: 'up-to-date', branch: safeBranch, sha: headSha, message: 'Already up to date' };
    if (await isAncestor(remoteSha, headSha)) return { status: 'up-to-date', branch: safeBranch, sha: headSha, message: 'Local branch is ahead of remote' };

    let target = remoteSha;
    const fastForward = await isAncestor(headSha, remoteSha);
    if (!fastForward) {
      let mergedTree: string | null = null;
      try {
        const res = await runGit(dir, ['merge-tree', '--write-tree', headSha, remoteSha], env);
        mergedTree = res.stdout.split(/\r?\n/)[0].trim();
      } catch (e) {
        if (exitCode(e) !== 1) throw (await related(dir, headSha, remoteSha)) ? e : unrelatedHistory(safeBranch);
      }
      if (!mergedTree) {
        const saved = await saveConflict(dir, headSha, env, pushRefusal);
        return {
          status: 'conflict-branch',
          branch: safeBranch,
          sha: headSha,
          ...saved,
          message: `The pull conflicted with remote ${safeBranch}. The local state was saved on ${saved.conflictBranch}, and index.html was left as it was.`,
        };
      }
      await assertSafeTree(dir, mergedTree);
      target = (await runGit(dir, ['commit-tree', mergedTree, '-p', headSha, '-p', remoteSha, '-m', `Merge origin/${safeBranch} into ${safeBranch}`], env)).stdout.trim();
    }

    try {
      await runGit(dir, ['merge', '-q', '--ff-only', '--no-autostash', target], env);
    } catch (e) {
      const { files } = await gitStatus(dir, safeBranch);
      if (!files.length) throw e;
      if ((await commitLocal('Save local edits before pull')).committed) {
        if (++saves === 3) throw new GitError('the pull was stopped, since files were saved during it three times in a row, pull again', 409);
      } else if (options.session && !restored && files.some((f) => f.path === 'index.html')) {
        await runGit(dir, ['checkout', '-q', 'HEAD', '--', 'index.html']);
        restored = true;
      } else {
        throw new GitError(`the pull was stopped, since ${files.slice(0, 5).map((f) => f.path).join(', ')} cannot be committed`, 409);
      }
      continue;
    }
    if (options.session) await options.session.disk.nudge();
    return fastForward
      ? { status: 'fast-forward', branch: safeBranch, sha: target, message: 'Fast-forwarded to remote' }
      : { status: 'merged', branch: safeBranch, sha: target, message: `Merged remote ${safeBranch} cleanly` };
  }
}

export async function gitCommitAndSync(
  dir: string,
  config: ServerConfig,
  options: {
    repo: string;
    branch: string;
    message: string;
    authorName: string;
    authorEmail: string;
    coAuthors?: CoAuthor[];
    primaryUserId?: string | null;
    members?: Member[];
    session?: ProjectSession;
    actor: GitActor | null;
  },
): Promise<{ commit: { committed: boolean; sha: string | null; message: string; coAuthors: CoAuthor[] }; pull: GitPullResult; pushed: boolean; pushError?: string }> {
  await authorizeRepoUse(config, options.repo, options.actor, 'write', 'to push to it');
  const commit = await gitCommit(dir, options);
  const pull = await gitPullSafe(dir, config, options);
  if (pull.status === 'conflict-branch' || pull.status === 'no-remote') return { commit, pull, pushed: false };
  try {
    await gitPush(dir, config, options.repo, options.branch, options.actor);
    return { commit, pull, pushed: true };
  } catch (e) {
    return { commit, pull, pushed: false, pushError: (e as Error).message };
  }
}

export type BackupSchedules = { list: () => Promise<ScheduledBackup[]>; one: (projectId: string) => Promise<ScheduledBackup | null> };

export class GitAutoBackup {
  private readonly config: ServerConfig;
  private readonly pool: ProjectPool;
  private readonly schedules: BackupSchedules;
  private readonly log: (message: string) => void;
  private readonly lastRun = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<string[]> | null = null;
  private stopped = false;

  constructor(config: ServerConfig, pool: ProjectPool, schedules: BackupSchedules, log: (message: string) => void = () => {}) {
    this.config = config;
    this.pool = pool;
    this.schedules = schedules;
    this.log = log;
  }

  start(intervalMs = 60_000): void {
    if (this.timer || intervalMs <= 0) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running?.catch(() => {});
  }

  tick(now = Date.now()): Promise<string[]> {
    if (this.stopped) return Promise.resolve([]);
    if (this.running) return this.running;
    this.running = this.runDue(now).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runDue(now: number): Promise<string[]> {
    const ran: string[] = [];
    let schedules: ScheduledBackup[];
    try {
      schedules = await this.schedules.list();
    } catch (e) {
      this.log(`auto-backup could not read the schedules: ${redact((e as Error).message)}`);
      return ran;
    }
    for (const schedule of schedules) {
      const { projectId } = schedule;
      if (this.stopped) break;
      if (schedule.minutes <= 0 || now - (this.lastRun.get(projectId) ?? 0) < schedule.minutes * 60_000) continue;
      if (this.pool.isDeleting(projectId)) continue;
      try {
        const done = await withGitLock(projectId, async () => {
          const fresh = await this.schedules.one(projectId);
          if (!fresh || fresh.minutes <= 0 || now - (this.lastRun.get(projectId) ?? 0) < fresh.minutes * 60_000) return false;
          if (this.pool.isDeleting(projectId)) return false;
          return this.pool.lease(projectId, fresh.slug, fresh.themeVersion, (session) => this.backup(projectId, fresh, session, now), false);
        });
        if (done) ran.push(projectId);
      } catch (e) {
        this.log(`auto-backup failed for ${projectId}: ${redact((e as Error).message)}`);
      }
    }
    return ran;
  }

  private async backup(projectId: string, schedule: ScheduledBackup, session: ProjectSession | undefined, now: number): Promise<boolean> {
    this.lastRun.set(projectId, now);
    const dir = this.pool.projectDir(projectId);
    if (!existsSync(join(dir, '.git'))) return false;
    await flushSession(session);
    const status = await gitStatus(dir, schedule.branch);
    if (!status.remote || (!status.dirty && status.ahead === 0)) return false;
    const actor = schedule.owner && { ...schedule.owner, self: false };
    if (!status.dirty) {
      const pull = await gitPullSafe(dir, this.config, {
        repo: schedule.repo,
        branch: schedule.branch,
        authorName: BOT_NAME,
        authorEmail: BOT_EMAIL,
        primaryUserId: null,
        members: schedule.members,
        session,
        actor,
      });
      if (pull.status === 'conflict-branch') {
        this.log(`auto-backup of ${projectId} hit a conflict and saved local commits on ${pull.conflictBranch}`);
        return true;
      }
      if (pull.status === 'no-remote') return false;
      await gitPush(dir, this.config, schedule.repo, schedule.branch, actor);
      return true;
    }
    const result = await gitCommitAndSync(dir, this.config, {
      repo: schedule.repo,
      branch: schedule.branch,
      message: `Auto-backup slides (${new Date(now).toISOString().slice(0, 16).replace('T', ' ')})`,
      authorName: BOT_NAME,
      authorEmail: BOT_EMAIL,
      primaryUserId: null,
      members: schedule.members,
      session,
      actor,
    });
    if (result.pushError) this.log(`auto-backup of ${projectId} was committed but not pushed: ${result.pushError}`);
    return true;
  }
}
