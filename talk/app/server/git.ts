import { AsyncLocalStorage } from 'node:async_hooks';
import { isUtf8 } from 'node:buffer';
import { execFile, spawn } from 'node:child_process';
import { createHash, createSign, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { readChecked } from '../../src/edit/disk.ts';
import { sameName } from '../../src/edit/http.ts';
import { personIdOf } from '../../src/edit/people.ts';
import type { ProjectSession } from '../../src/edit/project.ts';
import type { DeckCheck } from '../../src/session/authority.ts';
import { withSlide } from '../../src/session/decks.ts';
import { mergeDecks } from '../../src/session/merge-decks.ts';
import { slidesOf } from '../../src/session/slides.ts';
import type { ServerConfig } from './config.ts';
import type { DeviceGit } from './device-git.ts';
import type { ProjectPool } from './pool.ts';
import { editablePath, forgetCreatedTree, projectSizeBytes, untouchedCreatedFiles } from './files.ts';
import { sizeOnDisk, StorageFull, type GitLimits } from './storage.ts';
import type { ScheduledBackup } from './store.ts';
import { told } from './told.ts';

const execFileAsync = promisify(execFile);

const GIT_IGNORE_LINES = ['.session/', '.slides-sync/', '.DS_Store'];
const ATTRIBUTES = '* !ident !filter !working-tree-encoding\n';
const RESERVED = ['.session', '.slides-sync'];
const CHECKED = ['index.html', 'project.json', '.gitignore'];
const SPELLED = new Map([...RESERVED.map((name) => [sameName(name), '']), ...CHECKED.map((name) => [sameName(name), name])] as [string, string][]);
const REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export const isRepoSlug = (repo: string): boolean => REPO_SLUG.test(repo);
const WRITE_ROLES = new Set(['admin', 'maintain', 'write']);
const READ_ROLES = new Set([...WRITE_ROLES, 'triage', 'read']);
const ENV_KEYS = ['PATH', 'Path', 'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'SystemRoot', 'LANG', 'LC_ALL'];
const GIT_MS = 10 * 60_000;
const WATCH_MS = 500;
const TOKENS_KEPT = 1000;
export const BOT_NAME = 'tycho.talk Auto-Backup';
export const BOT_EMAIL = 'tycho-talk-bot@users.noreply.github.com';
const AUTO_SUBJECT = /^Auto-Backup \(\d{4}-\d\d-\d\d \d\d:\d\d\)$/;
const minuteOf = (now: number): string => new Date(now).toLocaleString('sv-SE').slice(0, 16);
const API_VERSION = '2022-11-28';

export type GitFileStatus = { path: string; status: string };

export type GitStatusInfo = {
  initialized: boolean;
  branch: string;
  remote: string | null;
  dirty: boolean;
  ahead: number;
  behind: number;
  staged: boolean;
  files: GitFileStatus[];
};

export type GitCommitEntry = { hash: string; authorName: string; date: string; subject: string; person: string | null; agent: string | null; auto: boolean; pushed: boolean };

export type GitConflicts = {
  sha: string;
  person: string | null;
  authorName: string;
  date: string;
  slides: { slide: number; number: number }[];
  files: string[];
};

export type GitPullResult = {
  status: 'up-to-date' | 'fast-forward' | 'merged' | 'conflict' | 'no-remote';
  branch: string;
  sha?: string;
  conflicts?: number;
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

class Waiting extends GitError {
  constructor(message: string) {
    super(message, 409);
  }
}

const UNREACHABLE =
  /could not resolve|couldn't resolve|failed to connect|couldn't connect|could not connect|connection (?:refused|reset|timed out)|operation timed out|timed out|network is (?:unreachable|down)|no route to host|^fetch failed/i;

export const isUnreachable = (e: unknown): boolean => UNREACHABLE.test(e instanceof Error ? e.message : String(e));

export function redact(text: string): string {
  return text
    .replace(/x-access-token:[^@\s'"]+/gi, 'x-access-token:***')
    .replace(/\bgh[opsur]_[A-Za-z0-9_]{10,}/g, '***')
    .replace(/(authorization:\s*(?:basic|bearer|token)\s+)[A-Za-z0-9+/=._-]+/gi, '$1***');
}

const LOCKED = /Unable to create '[^']*\.lock': File exists/;
const LOCK_LIMIT_MS = 3000;

async function onceUnlocked<T>(run: () => Promise<T>): Promise<T> {
  for (const end = Date.now() + LOCK_LIMIT_MS; ; await sleep(100)) {
    try {
      return await run();
    } catch (e) {
      if (!LOCKED.test((e as Error).message) || Date.now() > end) throw e;
    }
  }
}

export type GitHubAccount = { login: string; name: string; email: string; token: string };
export type SignedIn = () => Promise<GitHubAccount | null>;
export type Repositories = { has(dir: string): boolean; add(dir: string): void };

const nobody: SignedIn = async () => null;
let own: (DeviceGit & { repositories: Repositories; signal?: AbortSignal }) | null = null;
let signedIn = nobody;
type Automatic = { config: string[]; message: string; signal: AbortSignal };

const automatic = new AsyncLocalStorage<Automatic>();
const lfs = new AsyncLocalStorage<boolean>();

export function useGit(git: DeviceGit | null, repositories: Repositories, github: SignedIn = nobody, signal?: AbortSignal): void {
  own = git && { ...git, repositories, signal };
  signedIn = github;
}

const hasRepository = (dir: string): boolean => existsSync(join(dir, '.git'));

const cloning = new Set<string>();

export const mayRunGit = (dir: string): boolean => !own || !hasRepository(dir) || cloning.has(dir) || own.repositories.has(dir);

const SAFE_CONFIG = ['-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', '-c', 'safe.bareRepository=explicit'];
const OWN_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'en_US.UTF-8', LANGUAGE: 'en' };
const OWN_CONFIG = ['-c', 'log.showSignature=false', '-c', 'user.useConfigOnly=true'];
const INSIDE_CONFIG = [
  'credential.helper=',
  'filter.lfs.process=',
  'filter.lfs.required=false',
  ...['git@github.com:', 'ssh://git@github.com/'].map((address) => `url.https://github.com/.insteadOf=${address}`),
].flatMap((setting) => ['-c', setting]);
const LFS_FILTER = ['process=git-lfs filter-process', 'clean=git-lfs clean -- %f', 'smudge=git-lfs smudge -- %f', 'required=true'];
const LFS_CONFIG = LFS_FILTER.flatMap((setting) => ['-c', `filter.lfs.${setting}`]);
const NEVER_STALLS = { GIT_HTTP_LOW_SPEED_LIMIT: '1', GIT_HTTP_LOW_SPEED_TIME: '30' };
const SSH_NEVER_STALLS = ['ConnectTimeout=30', 'ServerAliveInterval=10', 'ServerAliveCountMax=3'].map((option) => ` -o ${option}`).join('');
const NEVER_ASKS = { GCM_INTERACTIVE: 'never', SSH_ASKPASS_REQUIRE: 'never', GIT_ASKPASS: '' };

export function gitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  if (own) return { ...NEVER_STALLS, ...own.env, ...OWN_ENV, ...(own.inside || automatic.getStore() ? NEVER_ASKS : {}), ...extra };
  const env: NodeJS.ProcessEnv = {};
  for (const key of ENV_KEYS) if (process.env[key] !== undefined) env[key] = process.env[key];
  return {
    ...env,
    ...NEVER_STALLS,
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: devNull,
    GIT_AUTHOR_NAME: BOT_NAME,
    GIT_AUTHOR_EMAIL: BOT_EMAIL,
    GIT_COMMITTER_NAME: BOT_NAME,
    GIT_COMMITTER_EMAIL: BOT_EMAIL,
    ...extra,
  };
}

const asPerson = (name: string, email: string): Record<string, string> => ({
  GIT_AUTHOR_NAME: name,
  GIT_AUTHOR_EMAIL: email,
  GIT_COMMITTER_NAME: name,
  GIT_COMMITTER_EMAIL: email,
});

async function identity(dir: string, name: string, email: string): Promise<Record<string, string>> {
  if (!own) return asPerson(name, email);
  const account = await signedIn();
  if (!account) return {};
  return runGit(dir, ['var', 'GIT_AUTHOR_IDENT']).then(
    () => ({}),
    () => asPerson(account.name || account.login, account.email),
  );
}

function commandOf(cwd: string, args: string[], extra?: Record<string, string>) {
  if (!mayRunGit(cwd)) throw new GitError('git was not found', 404);
  const env = { ...gitEnv(extra), GIT_CEILING_DIRECTORIES: dirname(cwd) };
  const config = [
    ...SAFE_CONFIG,
    ...(own ? OWN_CONFIG : []),
    ...(own?.inside ? INSIDE_CONFIG : []),
    ...(automatic.getStore()?.config ?? []),
    ...(lfs.getStore() ? LFS_CONFIG : []),
  ];
  return [own?.file ?? 'git', [...config, ...args], { cwd, env, windowsHide: true, timeout: own ? 0 : GIT_MS }] as const;
}

type Command = ReturnType<typeof commandOf>;
type Output = { stdout: string; stderr: string };

const execGit = ([file, args, options]: Command): Promise<Output> => execFileAsync(file, args, { ...options, maxBuffer: 16 * 1024 * 1024 });

type Run = (command: Command) => Promise<Output>;

const runGit = (cwd: string, args: string[], extra?: Record<string, string>, run?: Run): Promise<Output> =>
  own && !automatic.getStore() ? onceUnlocked(() => runOnce(cwd, args, extra, run)) : runOnce(cwd, args, extra, run);

async function runOnce(cwd: string, args: string[], extra: Record<string, string> = {}, run: Run = execGit): Promise<Output> {
  const command = commandOf(cwd, args, extra);
  try {
    return await run(command);
  } catch (e) {
    const err = e as Error & { code?: number | string; stderr?: string; stdout?: string };
    const detail = (err.stderr?.trim() || err.message).replaceAll(`${cwd}/`, '');
    const wrapped = new GitError(redact(`git ${args[args[0] === '-c' ? 2 : 0]} failed: ${detail}`));
    Object.assign(wrapped, { code: err.code, stdout: err.stdout });
    throw wrapped;
  }
}

const withHelpers =
  (signal?: AbortSignal, input = '') =>
  ([file, args, options]: Command): Promise<Output> =>
    new Promise((done, fail) => {
      const windows = process.platform === 'win32';
      const child = spawn(file, args, { ...options, detached: !windows });
      const output = { stdout: '', stderr: '' };
      for (const from of ['stdout', 'stderr'] as const) child[from].setEncoding('utf8').on('data', (part: string) => (output[from] += part));
      const end = () => {
        if (windows) return void execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {});
        try {
          process.kill(-child.pid!);
        } catch {}
      };
      signal?.addEventListener('abort', end);
      child.stdin.on('error', () => {}).end(input);
      child.on('error', fail);
      child.on('close', (code) => {
        signal?.removeEventListener('abort', end);
        if (code === 0) done(output);
        else fail(Object.assign(new Error(`git ended with ${code}`), { code, ...output }));
      });
    });

const OPENSSH = /^(["']?)(?:[^"']*[\\/])?ssh(?:\.exe)?\1(?:\s|$)/i;

async function sshEnv(dir: string): Promise<Record<string, string>> {
  if (!own) return {};
  const { GIT_SSH_COMMAND: chosen, GIT_SSH: program } = own.env;
  const command =
    chosen ||
    (await runGit(dir, ['config', '--get', 'core.sshCommand']).then(
      (r) => r.stdout.trim(),
      () => (program ? '' : 'ssh'),
    ));
  return OPENSSH.test(command) ? { GIT_SSH_COMMAND: command + SSH_NEVER_STALLS } : {};
}

const reach = async (dir: string, args: string[], env: Record<string, string> = {}, { signal = automatic.getStore()?.signal ?? own?.signal, input }: { signal?: AbortSignal; input?: string } = {}) => {
  const all = { ...(await sshEnv(dir)), ...env };
  signal?.throwIfAborted();
  return runGit(dir, args, all, withHelpers(signal, input));
};

async function blobOf(cwd: string, name: string): Promise<Buffer> {
  const [file, all, options] = commandOf(cwd, ['cat-file', 'blob', name]);
  return (await execFileAsync(file, all, { ...options, maxBuffer: 256 * 1024 * 1024, encoding: 'buffer' })).stdout;
}

async function textAt(dir: string, ref: string, check?: DeckCheck, path = 'index.html'): Promise<string | null> {
  const text = await blobOf(dir, `${ref}:${path}`).then(
    (b) => b.toString('utf8'),
    () => null,
  );
  if (text) check?.(text);
  return text;
}

async function checkTree(dir: string, check: DeckCheck | undefined, ref: string): Promise<void> {
  if (check) for (const path of CHECKED) await textAt(dir, ref, check, path);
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

async function installationToken(config: ServerConfig, installationId: string, repositories?: string[]): Promise<{ token: string; expiresAt: number }> {
  const res = await fetch(`${config.githubApiBase}/app/installations/${installationId}/access_tokens`, {
    method: 'POST',
    headers: { ...apiHeaders(`Bearer ${createAppJwt(config.githubAppId, config.githubAppPrivateKey)}`), 'Content-Type': 'application/json' },
    body: JSON.stringify(repositories ? { repositories } : {}),
  });
  if (!res.ok) throw new GitError(`GitHub did not give the app a token (${res.status})`, 502);
  const data = (await res.json()) as { token?: string; expires_at?: string };
  if (!data.token) throw new GitError('GitHub gave the app no token', 502);
  return { token: data.token, expiresAt: data.expires_at ? Date.parse(data.expires_at) : Date.now() + 30 * 60_000 };
}

async function installationOf(config: ServerConfig, target: string, path: string): Promise<string> {
  if (config.githubAppInstallationId) return config.githubAppInstallationId;
  const res = await fetch(`${config.githubApiBase}/${path}/installation`, { headers: apiHeaders(`Bearer ${createAppJwt(config.githubAppId, config.githubAppPrivateKey)}`) });
  if (!res.ok) throw new GitError(`the GitHub App is not installed on ${target} (${res.status})`, 400);
  const { id } = (await res.json()) as { id?: number };
  if (!id) throw new GitError(`GitHub did not name the installation of the app on ${target}`, 502);
  return String(id);
}

export async function mintInstallationToken(config: ServerConfig, repoSlug: string): Promise<string | null> {
  if (!config.githubAppId || !config.githubAppPrivateKey || !REPO_SLUG.test(repoSlug)) return null;
  const cached = tokenCache.get(repoSlug);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const minted = await installationToken(config, await installationOf(config, repoSlug, `repos/${repoSlug}`), [repoSlug.split('/')[1]]);
  if (tokenCache.size >= TOKENS_KEPT) tokenCache.delete(tokenCache.keys().next().value!);
  tokenCache.set(repoSlug, minted);
  return minted.token;
}

export type RepoPermission = (config: ServerConfig, repo: string, login: string, token?: string) => Promise<string>;

async function collaboratorPermission(config: ServerConfig, repo: string, login: string, given?: string): Promise<string> {
  const token = given ?? (await mintInstallationToken(config, repo));
  if (!token) throw new GitError('the GitHub App is not set up, so access to the repository cannot be checked', 400);
  const res = await fetch(`${config.githubApiBase}/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`, { headers: apiHeaders(`Bearer ${token}`) });
  if (res.status === 403 || res.status === 404) return 'none';
  if (!res.ok) throw new GitError(`GitHub could not check access to ${repo} (${res.status})`, 502);
  const data = (await res.json()) as { permission?: string; role_name?: string };
  return String(data.permission || data.role_name || 'none').toLowerCase();
}

export const githubHooks: { permission: RepoPermission } = { permission: collaboratorPermission };

export type GitActor = { login: string; role: string; self?: boolean; isOrgMember?: boolean };

type Access = 'read' | 'write';

const missingAccess = (repo: string, user: GitActor, access: Access, use: string) =>
  new GitError(`${user.self === false ? `${user.login} needs` : 'you need'} ${access} access to ${repo} ${use}`, 403);

const orgsOf = (config: ServerConfig): string[] => (config.githubAllowedOrgs.length ? config.githubAllowedOrgs : config.githubOrg ? [config.githubOrg] : []);

async function accessOf(config: ServerConfig, repo: string, user: GitActor): Promise<Access | null> {
  if (own || user.role === 'admin') return 'write';
  const owner = repo.split('/')[0].toLowerCase();
  const allowed = new Set([...orgsOf(config), user.login].map((o) => o.toLowerCase()));
  if (!allowed.has(owner)) throw new GitError(`repositories of ${owner} cannot be linked on this server`, 403);
  const level = await githubHooks.permission(config, repo, user.login);
  return WRITE_ROLES.has(level) ? 'write' : READ_ROLES.has(level) ? 'read' : null;
}

export async function authorizeRepoLink(config: ServerConfig, repo: string, user: GitActor): Promise<void> {
  if ((await accessOf(config, repo, user)) !== 'write') throw missingAccess(repo, user, 'write', 'to link it');
}

async function defaultBranchOf(config: ServerConfig, repo: string, dir: string): Promise<{ repo: string; branch: string }> {
  if (own) {
    const { stdout } = await reach(dir, ['ls-remote', '--symref', '--', remoteUrlFor(config, repo), 'HEAD'], await ownAccess(config));
    return { repo, branch: ((await gitHead(dir)) && (await headBranch(dir))) || /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(stdout)?.[1] || 'main' };
  }
  const token = await mintInstallationToken(config, repo);
  if (!token) return { repo, branch: 'main' };
  const res = await fetch(`${config.githubApiBase}/repos/${repo}`, { headers: apiHeaders(`Bearer ${token}`) });
  if (!res.ok) throw new GitError(`GitHub did not name the default branch of ${repo} (${res.status})`, 502);
  const { full_name: name, default_branch: branch } = (await res.json()) as { full_name?: string; default_branch?: string };
  return { repo: name && sameRepo(name, repo) ? name : repo, branch: branch || 'main' };
}

const sameRepo = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export async function linkTarget(
  config: ServerConfig,
  { normalized: repo, isLocal }: { normalized: string; isLocal: boolean },
  branch: string,
  link: { repo?: string; branch: string },
  dir: string,
): Promise<{ repo: string; branch: string }> {
  const present = link.repo && (isLocal ? repo === link.repo : sameRepo(repo, link.repo)) ? { repo: link.repo, branch: link.branch } : null;
  if (branch) return { repo: present?.repo ?? repo, branch };
  return present ?? (isLocal ? { repo, branch: 'main' } : defaultBranchOf(config, repo, dir));
}

export type Repository = { repo: string; time: number; private: boolean };

const SHOWN_REPOSITORIES = 20;
const CHECKED_REPOSITORIES = 60;

async function orgToken(config: ServerConfig, org: string): Promise<string> {
  if (!config.githubAppId || !config.githubAppPrivateKey) throw new GitError('the GitHub App is not set up, so the repositories cannot be listed', 400);
  return (await installationToken(config, await installationOf(config, org, `orgs/${encodeURIComponent(org)}`))).token;
}

type Listed = { full_name?: string; pushed_at?: string | null; private?: boolean; archived?: boolean; permissions?: { push?: boolean } };

function matching(listed: Listed[], query: string): Repository[] {
  const wanted = query.trim().toLowerCase();
  return listed.flatMap(({ full_name: repo, pushed_at: pushed, private: hidden, archived }) =>
    repo && REPO_SLUG.test(repo) && !archived && repo.toLowerCase().includes(wanted) ? [{ repo, time: Date.parse(pushed ?? '') || 0, private: !!hidden }] : [],
  );
}

export async function ownRepositories(config: ServerConfig, need: Access, query: string): Promise<{ owner: string; repositories: Repository[] }> {
  const account = await signedIn();
  if (!account) return { owner: '', repositories: [] };
  const repositories: Repository[] = [];
  for (let page = 1; page <= 10 && repositories.length < SHOWN_REPOSITORIES; page++) {
    const res = await fetch(`${config.githubApiBase}/user/repos?sort=pushed&per_page=100&page=${page}`, { headers: apiHeaders(`Bearer ${account.token}`) });
    if (!res.ok) throw new GitError(`GitHub could not list the repositories of ${account.login} (${res.status})`, 502);
    const listed = (await res.json()) as Listed[];
    repositories.push(...matching(need === 'write' ? listed.filter((r) => r.permissions?.push) : listed, query));
    if (listed.length < 100) break;
  }
  return { owner: account.login, repositories: repositories.slice(0, SHOWN_REPOSITORIES) };
}

export async function listRepositories(config: ServerConfig, user: GitActor, query: string): Promise<{ owner: string; repositories: Repository[] }> {
  if (own) return ownRepositories(config, 'write', query);
  const orgs = orgsOf(config);
  if (!orgs.length || (user.isOrgMember === false && user.role !== 'admin')) return { owner: user.login, repositories: [] };
  const found = new Map<string, Repository & { token: string }>();
  for (const org of config.githubAppInstallationId ? orgs.slice(0, 1) : orgs) {
    const token = await orgToken(config, org);
    for (let page = 1; page <= 10; page++) {
      const res = await fetch(`${config.githubApiBase}/installation/repositories?per_page=100&page=${page}`, { headers: apiHeaders(`Bearer ${token}`) });
      if (!res.ok) throw new GitError(`GitHub could not list the repositories of ${org} (${res.status})`, 502);
      const listed = ((await res.json()) as { repositories?: Listed[] }).repositories ?? [];
      for (const r of matching(listed, query)) if (orgs.some((o) => sameRepo(o, r.repo.split('/')[0]))) found.set(r.repo, { ...r, token });
      if (listed.length < 100) break;
    }
  }
  const newest = [...found.values()].sort((a, b) => b.time - a.time);
  const repositories: Repository[] = [];
  for (let at = 0; at < Math.min(newest.length, CHECKED_REPOSITORIES) && repositories.length < SHOWN_REPOSITORIES; at += 10) {
    const some = newest.slice(at, at + 10);
    const allowed = await Promise.all(some.map(async (r) => user.role === 'admin' || WRITE_ROLES.has(await githubHooks.permission(config, r.repo, user.login, r.token))));
    repositories.push(...some.filter((_, i) => allowed[i]).map(({ token: _, ...r }) => r));
  }
  return { owner: orgs[0], repositories: repositories.slice(0, SHOWN_REPOSITORIES) };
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

const withToken = (config: ServerConfig, token: string): Record<string, string> => ({
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: `http.${config.githubHost}/.extraheader`,
  GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`, 'utf8').toString('base64')}`,
});

async function ownAccess(config: ServerConfig): Promise<Record<string, string>> {
  const account = own?.inside ? await signedIn() : null;
  return account ? withToken(config, account.token) : {};
}

async function transportEnv(dir: string, config: ServerConfig, repo: string, extra: Record<string, string> = {}): Promise<Record<string, string>> {
  if (own) return { ...extra, ...(await ownAccess(config)) };
  const expected = remoteUrlFor(config, repo);
  const actual = await runGit(dir, ['remote', 'get-url', 'origin']).then(
    (r) => r.stdout.trim(),
    () => null,
  );
  if (actual !== expected) throw new GitError('the remote of this project does not match its link, link the repository again', 409);
  const token = REPO_SLUG.test(repo) ? await mintInstallationToken(config, repo) : null;
  return token ? { ...extra, ...withToken(config, token) } : extra;
}

export function ensureProjectGitignore(dir: string): void {
  const file = join(dir, '.gitignore');
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) return;
  const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const lines = existing.split(/\r?\n/).map((l) => l.trim());
  const missing = GIT_IGNORE_LINES.filter((entry) => !lines.includes(entry));
  if (!missing.length) return;
  const prefix = existing && !existing.endsWith('\n') ? `${existing}\n` : existing;
  writeFileSync(file, `${prefix}${missing.join('\n')}\n`, 'utf8');
}

const reserved = (path: string): boolean => {
  const top = path.split('/')[0];
  return (SPELLED.get(sameName(top)) ?? top) !== top;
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
    if (!own && mode === '120000') bad.push(`${path} (a link)`);
    else if (!own && mode === '160000') bad.push(`${path} (a submodule)`);
    else if (reserved(path)) bad.push(`${path} (reserved for the server)`);
    else if (path === 'index.html' && (mode === '100644' || mode === '100755')) hasDeck = true;
  }
  if (!hasDeck && !bad.some((e) => e.startsWith('index.html '))) bad.push('index.html (missing regular file)');
  return bad;
}

function notTaken(bad: string[]): GitError {
  const shown = bad.slice(0, 5).join(', ');
  return new GitError(`the remote branch was not taken, since it contains ${shown}${bad.length > 5 ? `, and ${bad.length - 5} more` : ''}`, 422);
}

async function assertSafeTree(dir: string, ref: string): Promise<void> {
  const bad = await unsafeEntries(dir, ref);
  if (bad.length) throw notTaken(bad);
}

async function assertRoom(dir: string, ref: string, room: number): Promise<void> {
  let grows = 0;
  for (const entry of (await runGit(dir, ['ls-tree', '-r', '-l', '-z', '--full-tree', ref])).stdout.split('\0')) {
    const tab = entry.indexOf('\t');
    const size = Number(entry.slice(0, tab).split(' ').at(-1));
    if (tab < 0 || !(size >= 0)) continue;
    const path = entry.slice(tab + 1);
    const before = await stat(join(dir, path)).then((info) => sizeOnDisk(info.size), (e) => {
      if (exitCode(e) === 'ENAMETOOLONG') throw notTaken([path]);
      return 0;
    });
    grows += Math.max(0, sizeOnDisk(size) - before);
  }
  if (grows > room) throw new StorageFull();
}

async function uncommittedBytes(dir: string): Promise<number> {
  if (!hasRepository(dir)) return projectSizeBytes(dir);
  const { files } = await gitStatus(dir);
  const sizes = await Promise.all(files.map(({ path }) => stat(join(dir, path)).then((info) => info.size, () => 0)));
  return sizes.reduce((sum, size) => sum + size, 0);
}

const roomOf = async (config: ServerConfig): Promise<number> => (await config.gitRoom?.()) ?? Infinity;

const packsOf = (dir: string): string => join(dir, '.git', 'objects', 'pack');

async function packBytes(dir: string): Promise<number> {
  const names = await readdir(packsOf(dir)).catch(() => []);
  const sizes = await Promise.all(names.map((name) => stat(join(packsOf(dir), name)).then((info) => info.size, () => 0)));
  return sizes.reduce((sum, size) => sum + size, 0);
}

async function withinRoom<T>(dir: string, room: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  if (room <= 0) throw new StorageFull();
  const before = await packBytes(dir);
  const halt = new AbortController();
  const watch = setInterval(() => void packBytes(dir).then((now) => now - before > room && halt.abort()), WATCH_MS);
  try {
    return await work(halt.signal);
  } catch (e) {
    if (!halt.signal.aborted) throw e;
    for (const name of await readdir(packsOf(dir))) if (name.startsWith('tmp_')) await rm(join(packsOf(dir), name), { force: true });
    throw new StorageFull();
  } finally {
    clearInterval(watch);
  }
}

async function initGit(dir: string, branch: string): Promise<void> {
  await runGit(dir, ['init', '--object-format=sha1', '-b', branch], {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'init.defaultRefFormat',
    GIT_CONFIG_VALUE_0: 'files',
  });
  own?.repositories.add(dir);
}

const headBranch = (dir: string): Promise<string | null> =>
  runGit(dir, ['symbolic-ref', '-q', '--short', 'HEAD']).then(
    (r) => r.stdout.trim(),
    () => null,
  );

const GITHUB = /^(?:https?:\/\/(?:[^@/]*@)?github\.com\/|(?:ssh:\/\/)?(?:[^@/]*@)?(?:ssh\.)?github\.com(?::\d+\/|[:/]))([^/]+\/[^/]+?)(?:\.git)?\/?$/i;

const nameOfRemote = (url: string): string => GITHUB.exec(url)?.[1] ?? url.replace(/^(\w+:\/\/)[^@/]*@/, '$1');

const ORIGIN = /^\[remote "origin"\]\n(?:[ \t].*\n)*?[ \t]+url = (.+)$/m;

export const repositoryIn = (dir: string): Promise<string | undefined> =>
  readFile(join(dir, '.git', 'config'), 'utf8').then(
    (config) => GITHUB.exec(ORIGIN.exec(config)?.[1] ?? '')?.[1],
    () => undefined,
  );

export async function gitBinding(dir: string, lastBranch = 'main'): Promise<{ githubRepo: string | undefined; githubBranch: string }> {
  const [url, branch] = hasRepository(dir) ? await Promise.all([originUrl(dir), headBranch(dir)]) : [null, null];
  return { githubRepo: url === null ? undefined : nameOfRemote(url), githubBranch: branch ?? lastBranch };
}

export async function leavesCommits(dir: string): Promise<boolean> {
  if (!own || !(await gitHead(dir)) || (await headBranch(dir))) return false;
  return !!(await runGit(dir, ['rev-list', '-n', '1', 'HEAD', '--not', '--branches', '--tags', '--remotes'])).stdout.trim();
}

async function switchBranch(dir: string, branch: string): Promise<void> {
  if ((await headBranch(dir)) === branch) return;
  if (await leavesCommits(dir)) await assertIdle(dir);
  if (!(await gitHead(dir))) return void (await runGit(dir, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`]));
  const [known, remote] = await Promise.all([`refs/heads/${branch}`, `refs/remotes/origin/${branch}`].map((ref) => refAt(dir, ref)));
  const start = known ?? remote;
  if (start) await assertSafeTree(dir, start);
  await runGit(dir, ['switch', '-q', ...(known ? [branch] : ['-c', branch, ...(remote ? [`origin/${branch}`] : [])])]);
}

export async function linkGitRepo(dir: string, config: ServerConfig, repo: string, branch = 'main'): Promise<{ repo: string; branch: string }> {
  const safeBranch = await validateBranchName(branch);
  ensureProjectGitignore(dir);
  if (!hasRepository(dir)) await initGit(dir, safeBranch);
  const before = await originUrl(dir);
  if (before === null) await runGit(dir, ['remote', 'add', 'origin', remoteUrlFor(config, repo)]);
  else if (!own || !sameRepo(nameOfRemote(before), repo)) {
    const url = remoteUrlFor(config, repo);
    if (before !== url) await dropRemoteRefs(dir);
    await runGit(dir, ['remote', 'set-url', 'origin', url]);
  }
  const head = await gitHead(dir);
  const isFetched = head && (await fetchBranch(dir, config, repo, safeBranch).catch((e) => {
    if (e instanceof StorageFull) throw e;
    return false;
  }));
  if (isFetched && !(await related(dir, head, `refs/remotes/origin/${safeBranch}`))) {
    throw unrelatedHistory(safeBranch);
  }
  if (own) await switchBranch(dir, safeBranch);
  return { repo: repo.trim(), branch: safeBranch };
}

export async function cloneRepo<T>(config: ServerConfig, repo: string, dir: string, signal: AbortSignal, read: (dir: string) => T): Promise<T> {
  cloning.add(dir);
  try {
    await reach(dir, ['clone', '-q', '--origin', 'origin', '--', remoteUrlFor(config, repo), '.'], await ownAccess(config), { signal });
    const talk = read(dir);
    await assertSafeTree(dir, 'HEAD');
    return talk;
  } finally {
    cloning.delete(dir);
  }
}

const unrelatedHistory = (branch: string) =>
  new GitError(`the history of branch ${branch} is unrelated to the history of this project, link an empty repository or a branch that does not exist yet, or pull a branch with an index.html into a new project`, 409);

const refAt = (dir: string, ref: string): Promise<string | null> =>
  runGit(dir, ['rev-parse', '--verify', '-q', ref]).then(
    (r) => r.stdout.trim() || null,
    () => null,
  );

const mergeBase = (dir: string, a: string, b: string): Promise<string | null> =>
  runGit(dir, ['merge-base', a, b]).then(
    (r) => r.stdout.trim(),
    () => null,
  );

const related = async (dir: string, a: string, b: string): Promise<boolean> => (await mergeBase(dir, a, b)) !== null;

const remoteRefs = (dir: string, format: string): Promise<string[]> =>
  runGit(dir, ['for-each-ref', `--format=${format}`, 'refs/remotes/origin']).then(
    (r) => r.stdout.split(/\r?\n/).filter(Boolean),
    () => [] as string[],
  );

async function dropRemoteRefs(dir: string): Promise<void> {
  for (const ref of await remoteRefs(dir, '%(refname)')) await runGit(dir, ['update-ref', '-d', ref]).catch(() => {});
}

export async function unlinkGitRepo(dir: string): Promise<void> {
  if (!hasRepository(dir)) return;
  await runGit(dir, ['remote', 'remove', 'origin']).catch((e) => {
    if (exitCode(e) !== 2) throw e;
  });
  await dropRemoteRefs(dir);
}

const originUrl = (dir: string): Promise<string | null> =>
  runGit(dir, ['config', '--get', 'remote.origin.url']).then(
    (r) => r.stdout.trim(),
    () => null,
  );

export async function withRemoteRollback<T>(dir: string, work: () => Promise<T>): Promise<T> {
  const git = hasRepository(dir);
  const url = git ? await originUrl(dir) : null;
  const refs = git ? await remoteRefs(dir, '%(refname) %(objectname)') : [];
  try {
    return await work();
  } catch (e) {
    await (async () => {
      if (!hasRepository(dir)) return;
      const now = await originUrl(dir);
      if (now !== url) await runGit(dir, url === null ? ['remote', 'remove', 'origin'] : ['remote', now === null ? 'add' : 'set-url', 'origin', url]);
      await dropRemoteRefs(dir);
      for (const ref of refs) await runGit(dir, ['update-ref', ...ref.split(' ')]);
    })().catch(() => {});
    throw e;
  }
}

const STATUS = ['status', '--porcelain=v2', '-z', '--ignore-submodules=dirty'];
const STAGED = /^(?:u|[12] [^.])/;
const PATH_FIELD: Record<string, number> = { 1: 8, 2: 9, u: 10 };

function comparedWith(branch: string): Record<string, string> {
  const count = Number(own?.env.GIT_CONFIG_COUNT ?? 0);
  return {
    GIT_CONFIG_COUNT: String(count + 2),
    [`GIT_CONFIG_KEY_${count}`]: `branch.${branch}.remote`,
    [`GIT_CONFIG_VALUE_${count}`]: 'origin',
    [`GIT_CONFIG_KEY_${count + 1}`]: `branch.${branch}.merge`,
    [`GIT_CONFIG_VALUE_${count + 1}`]: `refs/heads/${branch}`,
  };
}

export async function gitStatus(dir: string, linkedBranch?: string): Promise<GitStatusInfo> {
  if (!hasRepository(dir)) {
    return { initialized: false, branch: linkedBranch ?? 'main', remote: null, dirty: false, ahead: 0, behind: 0, staged: false, files: [] };
  }
  const [remote, status] = await Promise.all([originUrl(dir), readStatus(dir, linkedBranch)]);
  return { initialized: true, remote, ...status };
}

async function readStatus(dir: string, linkedBranch?: string): Promise<Omit<GitStatusInfo, 'initialized' | 'remote'>> {
  const porcelain = (await runGit(dir, [...STATUS, '--branch', '-uall'], linkedBranch ? comparedWith(linkedBranch) : {})).stdout;
  let branch = linkedBranch ?? 'main';
  let born = true;
  let upstream = '';
  let counts: { ahead: number; behind: number } | null = null;
  let staged = false;
  const files: GitFileStatus[] = [];
  const records = porcelain.split('\0');
  for (let i = 0; i < records.length; i++) {
    staged ||= !!own && STAGED.test(records[i]);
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
  const shown = files.filter((f) => !reserved(f.path));
  const compared = linkedBranch ?? branch;
  const { ahead, behind } = !born ? { ahead: 0, behind: 0 } : counts && upstream === `origin/${compared}` ? counts : await aheadBehind(dir, compared);
  return { branch, dirty: shown.length > 0, ahead, behind, staged, files: shown };
}

async function aheadBehind(dir: string, linkedBranch: string): Promise<{ ahead: number; behind: number }> {
  const tracking = `refs/remotes/origin/${linkedBranch}`;
  if (!(await refAt(dir, tracking))) {
    const count = await runGit(dir, ['rev-list', '--count', 'HEAD']).then((r) => Number(r.stdout.trim()));
    return { ahead: Number.isFinite(count) ? count : 0, behind: 0 };
  }
  const counts = await runGit(dir, ['rev-list', '--left-right', '--count', `HEAD...${tracking}`]).then((r) => r.stdout.trim());
  const [a, b] = counts.split(/\s+/).map(Number);
  return { ahead: Number.isFinite(a) ? a : 0, behind: Number.isFinite(b) ? b : 0 };
}

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';

export async function gitDiff(dir: string): Promise<{ diff: string; truncated: boolean }> {
  if (!hasRepository(dir)) return { diff: '', truncated: false };
  const shown = ['--', '.', ':(exclude)project.json', ':(exclude)tex.js'];
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=dirty'];
  const tracked = await runGit(dir, [...diff, 'HEAD', ...shown]).then(
    (r) => r.stdout,
    () =>
      runGit(dir, [...diff, EMPTY_TREE, ...shown]).then(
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

const AGENT_TRAILER = 'Slides-Agent';
const AGENT_EMAILS: Record<string, string> = { 'noreply@anthropic.com': 'claude', 'codex@openai.com': 'codex', 'noreply@openai.com': 'codex', 'cursoragent@cursor.com': 'cursor' };

const loginOf = (email: string): string | null => /^(?:\d+\+)?([^@+]+)@users\.noreply\.github\.com$/i.exec(email)?.[1].toLowerCase() ?? null;

const personOf = (members: Member[], email: string, name: string): string | null => {
  const login = loginOf(email);
  const member = login ? members.find((m) => m.login.toLowerCase() === login) : members.find((m) => m.name === name);
  return member ? personIdOf(member.userId) : null;
};

export async function gitLog(dir: string, limit = 30, members: Member[] = [], linkedBranch: string | null = null): Promise<GitCommitEntry[]> {
  if (!hasRepository(dir)) return [];
  const cap = Math.max(1, Math.min(100, Math.floor(limit)));
  const lines = (args: string[]) =>
    runGit(dir, args).then(
      (r) => r.stdout,
      () => '',
    );
  const [out, ahead] = await Promise.all([
    lines(['log', '-n', String(cap), `--pretty=format:%H%x1f%an%x1f%aI%x1f%s%x1f%ae%x1f%P%x1f%(trailers:key=${AGENT_TRAILER},valueonly,separator=%x2c)%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x2c)%x1e`]),
    linkedBranch ? lines(['rev-list', '-n', '1000', 'HEAD', '--not', '--remotes=origin']) : '',
  ]);
  const unpushed = new Set(ahead.split('\n').filter(Boolean));
  return out
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [hash, authorName, date, subject, email = '', parents = '', harness = '', others = ''] = entry.split('\x1f');
      const helper = [email, ...[...others.matchAll(/<([^>]*)>/g)].map((m) => m[1])].map((e) => AGENT_EMAILS[e.toLowerCase()]).find(Boolean);
      return {
        hash,
        authorName,
        date,
        subject,
        person: personOf(members, email, authorName),
        agent: harness.split(',')[0] || helper || null,
        auto: email === BOT_EMAIL || AUTO_SUBJECT.test(subject) || parents.includes(' '),
        pushed: !unpushed.has(hash),
      };
    });
}

export async function gitDeck(dir: string, config: ServerConfig, ref: string): Promise<string | null> {
  if (!/^[0-9a-f]{40,64}$/.test(ref) || !hasRepository(dir)) return null;
  return textAt(dir, ref, config.checkDeck);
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

const IN_PROGRESS: Record<string, string> = {
  'rebase-merge': 'Rebase in progress',
  'rebase-apply': 'Rebase in progress',
  MERGE_HEAD: 'Merge in progress',
  CHERRY_PICK_HEAD: 'Cherry-pick in progress',
  REVERT_HEAD: 'Revert in progress',
  'sequencer/todo': 'Cherry-pick in progress',
  BISECT_LOG: 'Bisect in progress',
};

async function inProgress(dir: string): Promise<string | null> {
  const names = Object.keys(IN_PROGRESS);
  const paths = (await runGit(dir, ['rev-parse', ...names.flatMap((name) => ['--git-path', name])])).stdout.split(/\r?\n/);
  const there = await Promise.all(
    names.map(async (name, i) => existsSync(resolve(dir, paths[i]!)) || (/^(?:CHERRY_PICK|REVERT)_HEAD$/.test(name) && !!(await refAt(dir, name)))),
  );
  const found = names[there.indexOf(true)];
  return found ? IN_PROGRESS[found]! : (await headBranch(dir)) ? null : 'Detached HEAD';
}

export const gitInProgress = async (dir: string): Promise<string | null> => (own && hasRepository(dir) ? inProgress(dir) : null);

async function assertIdle(dir: string): Promise<void> {
  const state = await gitInProgress(dir);
  if (state) throw new Waiting(state);
}

const indexInUse = (dir: string, env?: Record<string, string>): Promise<boolean> =>
  runGit(dir, [...STATUS, '-uno'], env).then((r) => r.stdout.split('\0').some((record) => STAGED.test(record)));

async function withoutHooks(dir: string): Promise<string[]> {
  const named = await runGit(dir, ['config', '--name-only', '-z', '--get-regexp', '^hook\\..*\\.event$']).then(
    (r) => r.stdout.split('\0').filter(Boolean),
    () => [],
  );
  const off = named.map((name) => `${name.slice(0, -'event'.length)}enabled=false`);
  return ['core.hooksPath=/dev/null', 'push.gpgSign=false', ...new Set(off)].flatMap((setting) => ['-c', setting]);
}

async function withLfs<T>(dir: string, work: () => Promise<T>): Promise<T> {
  if (!own || lfs.getStore() !== undefined) return work();
  const used = !!(await runGit(dir, ['ls-files', '-co', '--exclude-standard', '-z', '--', ':(attr:filter=lfs)'])).stdout;
  if (used) await runGit(dir, ['lfs', 'version']);
  return lfs.run(used, work);
}

const stagedFiles = (dir: string): Promise<string> => runGit(dir, ['diff', '--cached', '--name-only']).then((r) => r.stdout.trim());

function copyIndex(index: string, copy: string): void {
  const { mtimeMs } = statSync(index);
  copyFileSync(index, copy);
  const seconds = Math.floor(mtimeMs / 1000);
  utimesSync(copy, seconds, seconds);
}

const scratchIn = (dir: string, name: string): string => {
  mkdirSync(join(dir, '.session'), { recursive: true });
  return join(dir, '.session', `${name}.${randomBytes(6).toString('hex')}`);
};

async function stageAll(dir: string, env?: Record<string, string>): Promise<string> {
  const index = own ? (await runGit(dir, ['ls-files', '-s', '-z'], env)).stdout.split('\0') : [];
  const inside = index.filter((entry) => entry.startsWith('160000 ')).map((entry) => entry.slice(entry.indexOf('\t') + 1));
  const { stderr } = await runGit(dir, ['add', '-A', '--', '.', ...inside.map((path) => `:(exclude,literal)${path}`)], env);
  if (inside.length) await runGit(dir, ['update-index', '--remove', '--', ...inside], env);
  return stderr;
}

async function stageAllowed(dir: string, env?: Record<string, string>): Promise<void> {
  const stderr = await stageAll(dir, env);
  const embedded = own && /^warning: adding embedded git repository: .*$/m.exec(stderr)?.[0];
  if (embedded) {
    await runGit(dir, ['reset', '-q'], env).catch(() => {});
    throw new GitError(`git add failed: ${embedded}`);
  }
  await runGit(dir, ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...RESERVED], env);
  const index = (await runGit(dir, ['ls-files', '-s', '-z'], env)).stdout;
  const bad: string[] = [];
  for (const entry of index.split('\0')) {
    if (!entry) continue;
    const mode = entry.slice(0, entry.indexOf(' '));
    const path = entry.slice(entry.indexOf('\t') + 1);
    if ((!own && (mode === '120000' || mode === '160000')) || reserved(path)) bad.push(path);
  }
  if (bad.length) {
    await runGit(dir, ['reset', '-q'], env).catch(() => {});
    throw new GitError(`nothing was committed, since these files cannot be tracked: ${bad.slice(0, 5).join(', ')}`, 422);
  }
}

export async function flushSession(session: ProjectSession | undefined): Promise<void> {
  if (!session) return;
  if (!(await session.disk.flush())) throw new GitError('the deck could not be written to disk, so git was left as it was', 503);
  session.history.flush();
}

function deckOnDisk(dir: string, check?: DeckCheck): Buffer | null {
  const file = join(dir, 'index.html');
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() ? readChecked(file, check) : null;
}

async function stageDeckSnapshot(dir: string, bytes: Buffer, env?: Record<string, string>): Promise<void> {
  const tmp = scratchIn(dir, 'git-deck');
  writeFileSync(tmp, bytes);
  try {
    const blob = (await runGit(dir, ['hash-object', '-w', '--path=index.html', '--', tmp])).stdout.trim();
    const listed = (await runGit(dir, ['ls-files', '-s', '--', 'index.html'], env)).stdout;
    const mode = listed.slice(0, listed.indexOf(' ')) || '100644';
    await runGit(dir, ['update-index', '--add', '--cacheinfo', `${mode},${blob},index.html`], env);
  } finally {
    rmSync(tmp, { force: true });
  }
}

async function commitStaged(dir: string, deck: Buffer | null, message: string, env: Record<string, string>): Promise<boolean> {
  const chosen = own && (await stagedFiles(dir));
  if (!chosen) {
    await stageAllowed(dir);
    if (deck) await stageDeckSnapshot(dir, deck);
    if (!(await stagedFiles(dir))) return false;
  }
  try {
    await runGit(dir, ['commit', '-q', '-m', message], env);
  } catch (e) {
    if (!chosen) await runGit(dir, ['reset', '-q']).catch(() => {});
    throw e;
  }
  return true;
}

async function commitAside(dir: string, deck: Buffer | null, message: string, person: Record<string, string>): Promise<boolean> {
  const head = await gitHead(dir);
  const before = head ?? EMPTY_TREE;
  const index = resolve(dir, (await runGit(dir, ['rev-parse', '--git-path', 'index'])).stdout.trim());
  const copy = scratchIn(dir, 'git-index');
  const env = { GIT_INDEX_FILE: copy };
  try {
    if (existsSync(index)) copyIndex(index, copy);
    if (await indexInUse(dir, env)) throw new Waiting('the backup was stopped, since something is staged');
    const announced = (await runGit(dir, ['diff', '--name-only', '--no-renames', '--diff-filter=A', '--ignore-submodules=dirty', '-z'], env)).stdout.split('\0').filter(Boolean);
    const named = (...args: string[]) => announced.length && runGit(dir, [...args, '--', ...announced], { GIT_LITERAL_PATHSPECS: '1' });
    await stageAllowed(dir, env);
    if (deck) await stageDeckSnapshot(dir, deck, env);
    const tree = (await runGit(dir, ['write-tree'], env)).stdout.trim();
    if (tree === (await refAt(dir, `${before}^{tree}`))) return false;
    const commit = (await runGit(dir, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', message], person)).stdout.trim();
    await named('rm', '-q', '--cached');
    try {
      await runGit(dir, ['read-tree', '-i', '-m', before, commit]);
      await runGit(dir, ['update-ref', '-m', `commit: ${message.split('\n')[0]}`, 'HEAD', commit, head ?? '0'.repeat(commit.length)]);
    } catch (e) {
      const now = (await gitHead(dir)) ?? EMPTY_TREE;
      await onceUnlocked(() => runGit(dir, ['read-tree', '-i', '-m', commit, now])).catch(() => {});
      await named('add', '-N');
      throw now !== before || (await indexInUse(dir)) ? new Waiting((e as Error).message) : e;
    }
    await runGit(dir, ['update-index', '-q', '--refresh']).catch(() => {});
    return true;
  } finally {
    rmSync(copy, { force: true });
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
    agent?: string | null;
    limits?: GitLimits;
  },
): Promise<{ committed: boolean; sha: string | null; message: string; coAuthors: CoAuthor[] }> {
  await assertIdle(dir);
  await flushSession(options.session);
  if (options.limits?.gitRoom && (await uncommittedBytes(dir)) > (await options.limits.gitRoom())) throw new StorageFull();
  const session = options.session;
  const deck = session ? Buffer.from(session.disk.bom ? `\ufeff${session.authority.text}` : session.authority.text, 'utf8') : deckOnDisk(dir, options.limits?.checkDeck);
  const entries = historyEntries(dir);
  const nextCursor = cursorOf(entries);
  const coAuthors = options.coAuthors ?? (options.members ? collectCoAuthors(dir, options.primaryUserId ?? null, options.members, entries) : []);
  ensureProjectGitignore(dir);
  if (!hasRepository(dir)) await initGit(dir, 'main');
  const subject = options.message.trim() || `Update slides (${minuteOf(Date.now())})`;
  const trailers = [...(options.agent ? [`${AGENT_TRAILER}: ${options.agent}`] : []), ...coAuthors.map((c) => `Co-authored-by: ${c.name} <${c.email}>`)];
  const message = trailers.length ? `${subject}\n\n${trailers.join('\n')}` : subject;
  const env = await identity(dir, options.authorName, options.authorEmail);
  const commit = own && automatic.getStore() ? commitAside : commitStaged;
  const committed = await withLfs(dir, () => commit(dir, deck, message, env));
  const sha = await gitHead(dir);
  if (!committed) return { committed, sha, message: 'Nothing to commit', coAuthors: [] };
  recordCommitCursor(dir, nextCursor);
  return { committed, sha, message: subject, coAuthors };
}

export async function gitPush(
  dir: string,
  config: ServerConfig,
  repo: string,
  branch: string,
  actor: GitActor | null,
): Promise<{ branch: string; sha: string }> {
  await authorizeRepoUse(config, repo, actor, 'write', 'to push to it');
  await assertIdle(dir);
  const safeBranch = await validateBranchName(branch);
  const env = await transportEnv(dir, config, repo);
  const sha = (await runGit(dir, ['rev-parse', 'HEAD'])).stdout.trim();
  await withLfs(dir, async () => {
    if (lfs.getStore()) {
      const [ref, known, url] = [`refs/heads/${safeBranch}`, await refAt(dir, `refs/remotes/origin/${safeBranch}`), await originUrl(dir)];
      await reach(dir, ['lfs', 'pre-push', 'origin', url ?? ''], env, { input: `${ref} ${sha} ${ref} ${known ?? '0'.repeat(sha.length)}\n` });
    }
    await reach(dir, ['push', ...(automatic.getStore() ? ['--no-follow-tags'] : []), 'origin', `${sha}:refs/heads/${safeBranch}`], env);
  });
  await runGit(dir, ['update-ref', `refs/remotes/origin/${safeBranch}`, sha]);
  return { branch: safeBranch, sha };
}

export async function gitHead(dir: string): Promise<string | null> {
  if (!hasRepository(dir)) return null;
  return refAt(dir, 'HEAD');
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
  await gitCommit(dir, { ...options, limits: config, message: `Save the edits of the app before the offline edits of ${options.authorName}` });
  try {
    await gitPush(dir, config, options.repo, options.linkedBranch, options.actor);
  } catch {
    throw new GitError(`the edits of the app could not be pushed to ${options.linkedBranch} of ${options.repo} first. Press Commit and Sync under History in the app, then run tycho-talk sync again`, 412);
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
    const sha = (await runGit(dir, ['commit-tree', tree, '-p', options.start, '-m', `Offline edits of ${options.authorName}`], await identity(dir, options.authorName, options.authorEmail))).stdout.trim();
    const transport = await transportEnv(dir, config, options.repo);
    try {
      await reach(dir, ['push', `--force-with-lease=refs/heads/${branch}:`, 'origin', `${sha}:refs/heads/${branch}`], transport);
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

export async function gitBranches(dir: string, config: ServerConfig, repo: string, actor: GitActor | null): Promise<string[]> {
  await authorizeRepoUse(config, repo, actor, 'read', 'to list its branches');
  const { stdout } = await reach(dir, ['ls-remote', '--heads', 'origin'], await transportEnv(dir, config, repo));
  return stdout.split('\n').flatMap((line) => line.split('\trefs/heads/')[1] ?? []);
}

async function fetchBranch(dir: string, config: ServerConfig, repo: string, branch: string): Promise<boolean> {
  if (!hasRepository(dir)) return false;
  const safeBranch = await validateBranchName(branch);
  const env = await transportEnv(dir, config, repo);
  try {
    const args = ['fetch', '--no-tags', '--no-write-fetch-head', 'origin', `+refs/heads/${safeBranch}:refs/remotes/origin/${safeBranch}`];
    if (own) await reach(dir, args, env);
    else await withinRoom(dir, await roomOf(config), (signal) => reach(dir, ['-c', 'fetch.unpackLimit=1', ...args], env, { signal }));
  } catch (e) {
    if (!/couldn't find remote ref/i.test((e as Error).message)) throw e;
    await runGit(dir, ['update-ref', '-d', `refs/remotes/origin/${safeBranch}`]);
    return false;
  }
  const tracking = `refs/remotes/origin/${safeBranch}`;
  try {
    await checkTree(dir, config.checkDeck, tracking);
  } catch (e) {
    await runGit(dir, ['update-ref', '-d', tracking]);
    throw e;
  }
  return true;
}

const keptPath = (dir: string) => join(dir, '.session', 'git-conflicts.json');

const slideKey = (slide: string): string => createHash('sha256').update(slide).digest('hex');

function keptSlides(dir: string): Set<string> {
  try {
    const raw: unknown = JSON.parse(readFileSync(keptPath(dir), 'utf8'));
    return new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : []);
  } catch {
    return new Set();
  }
}

function keep(dir: string, key: string): void {
  mkdirSync(join(dir, '.session'), { recursive: true });
  const tmp = `${keptPath(dir)}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify([...keptSlides(dir), key])}\n`);
  renameSync(tmp, keptPath(dir));
}

const unmarked = (text: string): string => text.replace(/^\ufeff/, '');

type Sides = { base: string; ours: string; theirs: string };

async function sidesOf(dir: string, head: string, remote: string, check?: DeckCheck, current?: string): Promise<Sides | null> {
  const base = await mergeBase(dir, head, remote);
  if (!base) return null;
  const [was, ours, theirs] = await Promise.all([textAt(dir, base, check), current ?? textAt(dir, head, check), textAt(dir, remote, check)]);
  return was === null || ours === null || theirs === null ? null : { base: unmarked(was), ours: unmarked(ours), theirs: unmarked(theirs) };
}

const mergeSides = (dir: string, s: Sides) => {
  const kept = keptSlides(dir);
  return mergeDecks(s.base, s.ours, s.theirs, (slide) => kept.has(slideKey(slide)));
};

type Stage = { mode: string; name: string };
type Files = Map<string, Map<string, Stage>>;
type Side = 'github' | 'current';

const DERIVED = 'tex.js';

async function mergeTree(dir: string, remote: string, branch: string): Promise<{ tree: string; files: Files }> {
  let out: string;
  try {
    out = (await runGit(dir, ['merge-tree', '--write-tree', '-z', 'HEAD', remote])).stdout;
  } catch (e) {
    if (exitCode(e) !== 1) throw (await related(dir, 'HEAD', remote)) ? e : unrelatedHistory(branch);
    out = (e as { stdout?: string }).stdout ?? '';
  }
  const [tree, ...rest] = out.split('\0');
  const files: Files = new Map();
  for (const line of rest.slice(0, Math.max(0, rest.indexOf('')))) {
    const [, mode, name, stage, path] = /^(\d+) ([0-9a-f]+) ([123])\t([^]*)$/.exec(line) ?? [];
    if (path) files.set(path, (files.get(path) ?? new Map()).set(stage, { mode, name }));
  }
  return { tree, files };
}

const fileKey = (path: string, stages: Map<string, Stage>, side: Side): string =>
  slideKey([path, stages.get('2')?.name, stages.get('3')?.name, side].join('\0'));

function sideOf(kept: Set<string>, path: string, stages: Map<string, Stage>): Side | null {
  if (path === DERIVED) return 'current';
  return (['github', 'current'] as const).find((side) => kept.has(fileKey(path, stages, side))) ?? null;
}

function unsettled(dir: string, files: Files, deck: boolean): Files {
  const kept = keptSlides(dir);
  return new Map([...files].filter(([path, stages]) => own && !(deck && path === 'index.html') && !sideOf(kept, path, stages)));
}

type Meeting = { remote: string; sides: Sides | null; slides: { ours: number; theirs: number; number: number }[]; files: Files };

async function meeting(dir: string, linkedBranch: string, session: ProjectSession | undefined, check?: DeckCheck): Promise<Meeting | null> {
  if (!hasRepository(dir)) return null;
  const { ahead, behind } = await aheadBehind(dir, linkedBranch).catch(() => ({ ahead: 0, behind: 0 }));
  if (!ahead || !behind) return null;
  const remote = (await runGit(dir, ['rev-parse', `refs/remotes/origin/${linkedBranch}`])).stdout.trim();
  const current = session?.authority.text ?? deckOnDisk(dir, check)?.toString('utf8');
  const sides = await sidesOf(dir, 'HEAD', remote, check, current);
  const slides = sides ? mergeSides(dir, sides).conflicts : [];
  const merged = own && (await mergeTree(dir, remote, linkedBranch).catch(() => null));
  const files: Files = merged ? unsettled(dir, merged.files, !!sides) : new Map();
  return slides.length || files.size ? { remote, sides, slides, files } : null;
}

async function otherCommit(dir: string, { remote, slides, files }: Meeting): Promise<{ authorName: string; email: string; date: string }> {
  const paths = slides.length ? ['index.html'] : files.keys();
  const last = ['log', '-1', '--no-merges', '--format=%an%x1f%ae%x1f%aI', remote, '--not', 'HEAD', '--', ...paths];
  const [authorName = '', email = '', date = ''] = (await runGit(dir, last, { GIT_LITERAL_PATHSPECS: '1' })).stdout.trim().split('\x1f');
  return { authorName, email, date };
}

export async function gitConflicts(dir: string, linkedBranch: string, session: ProjectSession | undefined, members: Member[] = [], check?: DeckCheck): Promise<GitConflicts | null> {
  const met = await meeting(dir, linkedBranch, session, check).catch((e) => {
    if (e instanceof StorageFull) return null;
    throw e;
  });
  if (!met) return null;
  const { authorName, email, date } = await otherCommit(dir, met);
  const slides = met.slides.map((c) => ({ slide: c.theirs, number: c.number }));
  return { sha: met.remote, person: personOf(members, email, authorName), authorName, date, slides, files: [...met.files.keys()] };
}

export async function resolveSlide(
  dir: string,
  options: { branch: string; sha: string; slide: number; use: Side; person: string; session: ProjectSession | undefined; check?: DeckCheck },
): Promise<void> {
  const { session, person, check } = options;
  if (!session) throw new GitError('the deck is not open', 409);
  await flushSession(session);
  const met = await meeting(dir, options.branch, session, check);
  const sides = met?.remote === options.sha ? met.sides : null;
  const time = met ? Date.parse((await otherCommit(dir, met)).date) || Date.now() : 0;
  const slides = sides ? mergeSides(dir, { ...sides, ours: unmarked(session.authority.text) }).conflicts : [];
  const conflict = slides.find((c) => c.theirs === options.slide);
  if (!sides || !conflict) throw new GitError('the slide has no conflict any more', 409);
  if (options.use === 'github') {
    const text = withSlide(session.authority.text, sides.theirs, conflict.theirs, conflict.ours);
    if (text === null) throw new GitError('the slide has no conflict any more', 409);
    session.history.replace(text, person, { time, slide: true });
    return;
  }
  const { start, end } = slidesOf(sides.theirs)[conflict.theirs];
  session.history.add(person);
  keep(dir, slideKey(sides.theirs.slice(start, end)));
}

type FileConflict = { branch: string; sha: string; path: string; session: ProjectSession | undefined };

async function stagesOf(dir: string, { branch, sha, path, session }: FileConflict): Promise<Map<string, Stage>> {
  const met = await meeting(dir, branch, session);
  const stages = met?.remote === sha ? met.files.get(path) : undefined;
  if (!stages) throw new GitError('the file has no conflict any more', 409);
  return stages;
}

export async function resolveFile(dir: string, { use, ...conflict }: FileConflict & { use: Side }): Promise<void> {
  keep(dir, fileKey(conflict.path, await stagesOf(dir, conflict), use));
}

const SHOWN_TEXT_MAX = 1024 * 1024;
const LFS_POINTER = /^version https:\/\/git-lfs\.github\.com\/spec\/v1\n(?:.+\n)*size (\d+)\n$/;

type FileVersion = { size: number; text: string | null };

async function versionAt(dir: string, stage: Stage | undefined): Promise<FileVersion | null> {
  if (!stage) return null;
  const size = Number((await runGit(dir, ['cat-file', '-s', stage.name])).stdout);
  const bytes = size > SHOWN_TEXT_MAX ? null : await blobOf(dir, stage.name);
  if (!bytes || !isUtf8(bytes) || bytes.includes(0)) return { size, text: null };
  const text = bytes.toString('utf8');
  const stored = LFS_POINTER.exec(text);
  return stored ? { size: Number(stored[1]), text: null } : { size, text };
}

export async function versionsOfFile(dir: string, conflict: FileConflict): Promise<Record<Side, FileVersion | null>> {
  const stages = await stagesOf(dir, conflict);
  const [current, github] = await Promise.all(['2', '3'].map((n) => versionAt(dir, stages.get(n))));
  return { current, github };
}

async function mergeFile(dir: string, scratch: string, stages: Map<string, Stage>): Promise<Stage> {
  const [base, ours, theirs] = ['1', '2', '3'].map((n) => stages.get(n));
  if (!ours || !theirs) return (ours ?? theirs ?? base)!;
  const files = [ours, base, theirs].map((side, i) => ({ side, path: `${scratch}.${i}` }));
  try {
    for (const { side, path } of files) await writeFile(path, side ? await blobOf(dir, side.name) : '');
    await runGit(dir, ['merge-file', '--ours', '-q', ...files.map((f) => f.path)]);
    return { mode: ours.mode, name: (await runGit(dir, ['hash-object', '-w', '--no-filters', '--', files[0].path])).stdout.trim() };
  } catch {
    return ours;
  } finally {
    await Promise.all(files.map((f) => rm(f.path, { force: true })));
  }
}

async function mergedTree(dir: string, head: string, remote: string, branch: string, check?: DeckCheck): Promise<{ tree: string } | { conflicts: number }> {
  const sides = await sidesOf(dir, head, remote, check);
  const deck = sides && mergeSides(dir, sides);
  const { tree, files } = await mergeTree(dir, remote, branch);
  const conflicts = (deck?.conflicts.length ?? 0) + unsettled(dir, files, !!deck).size;
  if (conflicts) return { conflicts };
  if (!files.size && !deck) return { tree };
  const scratch = scratchIn(dir, 'git-merge');
  const env = { GIT_INDEX_FILE: `${scratch}.index` };
  try {
    await runGit(dir, ['read-tree', tree], env);
    const put = ({ mode, name }: Stage, path: string) => runGit(dir, ['update-index', '--add', '--cacheinfo', `${mode},${name},${path}`], env);
    const kept = keptSlides(dir);
    for (const [path, stages] of files) {
      if (path === 'index.html' && deck) continue;
      const stage = own ? stages.get(sideOf(kept, path, stages) === 'github' ? '3' : '2') : await mergeFile(dir, scratch, stages);
      if (stage) await put(stage, path);
      else await runGit(dir, ['update-index', '--force-remove', '--', path], env);
    }
    if (deck) {
      const mark = (await textAt(dir, head))?.startsWith('\ufeff') ? '\ufeff' : '';
      await writeFile(`${scratch}.html`, mark + deck.text);
      await put({ mode: '100644', name: (await runGit(dir, ['hash-object', '-w', '--no-filters', '--', `${scratch}.html`])).stdout.trim() }, 'index.html');
    }
    return { tree: (await runGit(dir, ['write-tree'], env)).stdout.trim() };
  } finally {
    await Promise.all([rm(`${scratch}.index`, { force: true }), rm(`${scratch}.html`, { force: true })]);
  }
}

async function remoteThemePin(dir: string, sha: string): Promise<string | null> {
  try {
    const { themeVersion } = JSON.parse((await runGit(dir, ['show', `${sha}:project.json`])).stdout);
    return typeof themeVersion === 'string' ? themeVersion : null;
  } catch {
    return null;
  }
}

const isPartial = async (dir: string): Promise<boolean> => !!own && !automatic.getStore() && hasRepository(dir) && !!(await stagedFiles(dir));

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
    partial?: boolean;
    mergeMessage?: string;
  },
): Promise<GitPullResult> {
  await assertIdle(dir);
  await authorizeRepoUse(config, options.repo, options.actor, 'read', 'to pull from it');
  const safeBranch = await validateBranchName(options.branch);
  if (!hasRepository(dir)) return { status: 'no-remote', branch: safeBranch, message: 'Git repository is not initialized' };
  await flushSession(options.session);
  const env = await transportEnv(dir, config, options.repo, await identity(dir, options.authorName, options.authorEmail));
  if (!(await fetchBranch(dir, config, options.repo, safeBranch))) {
    return { status: 'up-to-date', branch: safeBranch, message: `Remote branch ${safeBranch} does not exist yet` };
  }
  const tracking = `refs/remotes/origin/${safeBranch}`;
  const remoteSha = (await runGit(dir, ['rev-parse', tracking])).stdout.trim();
  await assertSafeTree(dir, remoteSha);
  if (!own) {
    await assertRoom(dir, remoteSha, await roomOf(config));
    mkdirSync(join(dir, '.git', 'info'), { recursive: true });
    writeFileSync(join(dir, '.git', 'info', 'attributes'), ATTRIBUTES);
  }
  const localSha = await gitHead(dir);
  const partial = options.partial ?? (await isPartial(dir));
  const commitLocal = () =>
    gitCommit(dir, {
      message: automatic.getStore()?.message ?? 'Save local edits before pull',
      authorName: options.authorName,
      authorEmail: options.authorEmail,
      coAuthors: options.coAuthors,
      primaryUserId: options.primaryUserId,
      members: options.members,
      session: options.session,
      limits: config,
    });

  if (!localSha) {
    const created = untouchedCreatedFiles(dir);
    if (created) {
      const themeVersion = await remoteThemePin(dir, remoteSha);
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
    throw unrelatedHistory(safeBranch);
  }

  const isAncestor = (a: string, b: string) =>
    runGit(dir, ['merge-base', '--is-ancestor', a, b]).then(
      () => true,
      () => false,
    );
  if (!partial && (await gitStatus(dir, safeBranch)).dirty) await commitLocal();
  for (let saves = 0, restored = false; ; ) {
    const headSha = (await runGit(dir, ['rev-parse', 'HEAD'])).stdout.trim();
    if (headSha === remoteSha) return { status: 'up-to-date', branch: safeBranch, sha: headSha, message: 'Already up to date' };
    if (await isAncestor(remoteSha, headSha)) return { status: 'up-to-date', branch: safeBranch, sha: headSha, message: 'Local branch is ahead of remote' };

    let target = remoteSha;
    const fastForward = await isAncestor(headSha, remoteSha);
    if (!fastForward) {
      const merged = await mergedTree(dir, headSha, remoteSha, safeBranch, config.checkDeck);
      if ('conflicts' in merged) {
        return { status: 'conflict', branch: safeBranch, sha: headSha, conflicts: merged.conflicts, message: `${merged.conflicts} ${merged.conflicts === 1 ? 'conflict' : 'conflicts'}` };
      }
      await assertSafeTree(dir, merged.tree);
      await checkTree(dir, config.checkDeck, merged.tree);
      target = (await runGit(dir, ['commit-tree', merged.tree, '-p', headSha, '-p', remoteSha, '-m', options.mergeMessage?.trim() || `Merge origin/${safeBranch} into ${safeBranch}`], env)).stdout.trim();
    }

    try {
      await runGit(dir, ['merge', '-q', '--ff-only', '--no-autostash', target], env);
    } catch (e) {
      const { files } = await gitStatus(dir, safeBranch);
      if (partial || !files.length) throw e;
      if ((await commitLocal()).committed) {
        if (++saves === 3) throw new GitError('the pull was stopped, since files were saved during it three times in a row, pull again', 409);
      } else if (options.session && !restored && files.some((f) => f.path === 'index.html')) {
        await runGit(dir, ['checkout', '-q', 'HEAD', '--', 'index.html']);
        restored = true;
      } else {
        throw new GitError(`the pull was stopped, since ${files.slice(0, 5).map((f) => f.path).join(', ')} cannot be committed`, 409);
      }
      continue;
    }
    rmSync(keptPath(dir), { force: true });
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
    mergeMessage?: string;
    authorName: string;
    authorEmail: string;
    coAuthors?: CoAuthor[];
    primaryUserId?: string | null;
    members?: Member[];
    session?: ProjectSession;
    actor: GitActor | null;
    agent?: string | null;
  },
): Promise<{ commit: { committed: boolean; sha: string | null; message: string; coAuthors: CoAuthor[] }; pull: GitPullResult; pushed: boolean; pushError?: string }> {
  await authorizeRepoUse(config, options.repo, options.actor, 'write', 'to push to it');
  if (!(await gitHead(dir))) {
    const pull = await gitPullSafe(dir, config, options);
    if (pull.status === 'fast-forward') return { commit: { committed: false, sha: pull.sha ?? null, message: 'Nothing to commit', coAuthors: [] }, pull, pushed: true };
  }
  const partial = await isPartial(dir);
  const commit = await gitCommit(dir, { ...options, limits: config });
  const pull = await gitPullSafe(dir, config, { ...options, partial });
  if (pull.status === 'conflict' || pull.status === 'no-remote') return { commit, pull, pushed: false };
  try {
    await gitPush(dir, config, options.repo, options.branch, options.actor);
    return { commit, pull, pushed: true };
  } catch (e) {
    return { commit, pull, pushed: false, pushError: own ? (e as Error).message : (told(e, [config.dataDir]) ?? 'request failed') };
  }
}

export type BackupSchedules = { list: () => Promise<ScheduledBackup[]>; one: (projectId: string) => Promise<ScheduledBackup | null> };

export type PinTheme = (projectId: string, pull: GitPullResult) => Promise<void>;

const LANES = 4;
const KEPT_MS = 30_000;

export async function inLanes<T>(items: T[], work: (item: T) => Promise<unknown>): Promise<void> {
  const left = [...items];
  const lane = async () => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) await work(item);
  };
  await Promise.all(Array.from({ length: LANES }, lane));
}

export type Saved = 'saved' | 'waiting' | 'unsaved' | 'failed';
type Copied = { dirty: boolean; ahead: number; idle: boolean; conflict: boolean };
type Kept = { at: number; now: Copied | null; reading: Promise<void> };

const isSaved = ({ dirty, ahead }: { dirty: boolean; ahead: number }): boolean => !dirty && !ahead;

async function copiedFrom(dir: string): Promise<Copied> {
  const head = await readFile(join(dir, '.git', 'HEAD'), 'utf8');
  const named = /^ref: refs\/heads\/(?!\.invalid$)(.+)$/m.exec(head)?.[1];
  const { branch, dirty, ahead, behind, staged } = await readStatus(dir, named);
  const idle = head.startsWith('ref:') && !staged && !Object.keys(IN_PROGRESS).some((name) => existsSync(join(dir, '.git', name)));
  return { dirty, ahead, idle, conflict: idle && ahead > 0 && behind > 0 && !!(await gitConflicts(dir, branch, undefined)) };
}

export class GitAutoBackup {
  private readonly config: ServerConfig;
  private readonly pool: ProjectPool;
  private readonly schedules: BackupSchedules;
  private readonly pinTheme: PinTheme;
  private readonly limits: (projectId: string) => Promise<GitLimits>;
  private readonly log: (message: string) => void;
  private readonly lastRun = new Map<string, number>();
  private readonly errors = new Map<string, string>();
  private readonly busy = new Set<string>();
  private readonly scheduled = new Set<string>();
  private readonly pushes = new Set<string>();
  private readonly kept = new Map<string, Kept>();
  private readonly running = new Set<Promise<string[]>>();
  private readonly leaving = new AbortController();
  readonly signal = this.leaving.signal;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    config: ServerConfig,
    pool: ProjectPool,
    schedules: BackupSchedules,
    pinTheme: PinTheme,
    log: (message: string) => void = () => {},
    limits: GitAutoBackup['limits'] = async () => ({}),
  ) {
    this.config = config;
    this.pool = pool;
    this.schedules = schedules;
    this.pinTheme = pinTheme;
    this.limits = limits;
    this.log = log;
  }

  start(intervalMs = 60_000): void {
    if (this.timer || intervalMs <= 0) return;
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    this.leaving.abort();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await Promise.all(this.running);
  }

  tick(now = Date.now()): Promise<string[]> {
    const run = this.runDue(now).finally(() => this.running.delete(run));
    this.running.add(run);
    return run;
  }

  errorOf(projectId: string, status: { dirty: boolean; ahead: number }): string | null {
    if (isSaved(status)) this.forget(projectId);
    return this.errors.get(projectId) ?? null;
  }

  changed(projectId: string): void {
    const kept = this.kept.get(projectId);
    if (kept) kept.at = 0;
  }

  savedOf(projectId: string, minutes = 0): Saved | null {
    const now = this.kept.get(projectId)?.now;
    if (!now) return null;
    if (isSaved(now)) return 'saved';
    if (now.conflict || this.errors.has(projectId)) return 'failed';
    return this.pushes.has(projectId) || (minutes > 0 && now.idle && this.scheduled.has(projectId)) ? 'waiting' : 'unsaved';
  }

  read({ id, slug, themeVersion }: { id: string; slug: string; themeVersion: string }, again: boolean): Promise<void> {
    const kept = this.kept.get(id) ?? { at: 0, now: null, reading: Promise.resolve() };
    this.kept.set(id, kept);
    const enough = Date.now() - kept.at < KEPT_MS || (again && !!kept.now && isSaved(kept.now));
    if (kept.at && enough) return kept.reading;
    kept.at = Date.now();
    const look = async () => {
      await flushSession(await this.pool.loaded(id, slug, themeVersion));
      kept.now = await copiedFrom(this.pool.projectDir(id));
      this.errorOf(id, kept.now);
    };
    return (kept.reading = kept.reading.then(look).catch(() => void (kept.now = null)));
  }

  async pushing<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    this.pushes.add(projectId);
    try {
      return await work();
    } finally {
      this.pushes.delete(projectId);
    }
  }

  forget(projectId: string): void {
    this.errors.delete(projectId);
  }

  private failed(projectId: string, e: Error | string): void {
    const message = redact(e instanceof Error ? e.message : e);
    this.log(`auto-backup failed for ${projectId}: ${message}`);
    this.scheduled.delete(projectId);
    if (LOCKED.test(message)) return void this.lastRun.delete(projectId);
    if (!(e instanceof Waiting) && !isUnreachable(e)) this.errors.set(projectId, message);
  }

  private isDue({ projectId, minutes }: ScheduledBackup, now: number): boolean {
    return minutes > 0 && now - (this.lastRun.get(projectId) ?? 0) >= minutes * 60_000 && !this.pool.isDeleting(projectId);
  }

  private async runDue(now: number): Promise<string[]> {
    const ran: string[] = [];
    let schedules: ScheduledBackup[];
    try {
      schedules = this.signal.aborted ? [] : await this.schedules.list();
    } catch (e) {
      this.log(`auto-backup could not read the schedules: ${redact((e as Error).message)}`);
      return ran;
    }
    const due = schedules.filter((schedule) => !this.busy.has(schedule.projectId) && this.isDue(schedule, now)).map((schedule) => schedule.projectId);
    for (const projectId of due) this.busy.add(projectId);
    await inLanes(due, async (projectId) => {
      if (!this.signal.aborted && (await this.runOne(projectId, now))) ran.push(projectId);
      this.busy.delete(projectId);
      this.changed(projectId);
    });
    return ran;
  }

  private async runOne(projectId: string, now: number): Promise<boolean> {
    try {
      return await withGitLock(projectId, async () => {
        const fresh = await this.schedules.one(projectId);
        if (!fresh || !this.isDue(fresh, now)) return false;
        const backup = async (session?: ProjectSession) => {
          const { ran, pull } = await this.backup(projectId, fresh, session, now);
          if (pull) await this.pinTheme(projectId, pull);
          return ran;
        };
        return this.pool.lease(projectId, fresh.slug, fresh.themeVersion, backup, false);
      });
    } catch (e) {
      this.failed(projectId, e as Error);
      return false;
    }
  }

  private async backup(
    projectId: string,
    schedule: ScheduledBackup,
    session: ProjectSession | undefined,
    now: number,
  ): Promise<{ ran: boolean; pull?: GitPullResult }> {
    const dir = this.pool.projectDir(projectId);
    const there = hasRepository(dir);
    if (own && there && ((await inProgress(dir)) || (await indexInUse(dir)))) {
      this.scheduled.delete(projectId);
      return { ran: false };
    }
    this.lastRun.set(projectId, now);
    this.scheduled.add(projectId);
    this.forget(projectId);
    if (!there) return { ran: false };
    const message = `Auto-Backup (${minuteOf(now)})`;
    return automatic.run({ config: await withoutHooks(dir), message, signal: this.signal }, () => this.commitAndPush(projectId, dir, schedule, session, message));
  }

  private async commitAndPush(
    projectId: string,
    dir: string,
    schedule: ScheduledBackup,
    session: ProjectSession | undefined,
    message: string,
  ): Promise<{ ran: boolean; pull?: GitPullResult }> {
    await flushSession(session);
    const status = await gitStatus(dir, schedule.branch);
    if (!status.remote || (!status.dirty && status.ahead === 0)) return { ran: false };
    const config = { ...this.config, ...(await this.limits(projectId)) };
    if (await gitConflicts(dir, schedule.branch, session, [], config.checkDeck)) return { ran: false };
    return withLfs(dir, async () => {
      const options = {
        repo: schedule.repo,
        branch: schedule.branch,
        authorName: BOT_NAME,
        authorEmail: BOT_EMAIL,
        primaryUserId: own && (schedule.members.find((m) => m.login === schedule.owner?.login)?.userId ?? null),
        members: schedule.members,
        session,
        actor: schedule.owner && { ...schedule.owner, self: false },
      };
      if (!status.dirty) {
        const pull = await gitPullSafe(dir, config, options);
        if (pull.status === 'conflict') {
          this.log(`auto-backup of ${projectId} stopped at ${pull.message}`);
          return { ran: true, pull };
        }
        if (pull.status === 'no-remote') return { ran: false };
        await gitPush(dir, this.config, schedule.repo, schedule.branch, options.actor);
        return { ran: true, pull };
      }
      const result = await gitCommitAndSync(dir, config, { ...options, message });
      if (result.pull.status === 'conflict') this.log(`auto-backup of ${projectId} stopped at ${result.pull.message}`);
      if (result.pushError) this.failed(projectId, result.pushError);
      return { ran: true, pull: result.pull };
    });
  }
}
