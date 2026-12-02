import { execFile } from 'node:child_process';
import { createSign, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { personIdOf } from '../../src/edit/people.ts';
import type { ProjectSession } from '../../src/edit/project.ts';
import type { ServerConfig } from './config.ts';
import type { ProjectPool } from './pool.ts';
import type { UserRecord } from './store.ts';

const execFileAsync = promisify(execFile);

const GIT_IGNORE_LINES = ['.session/', '.slides-sync/', '.DS_Store'];
const REPO_SLUG = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,120}$/;

export type GitFileStatus = {
  path: string;
  status: string;
};

export type GitStatusInfo = {
  initialized: boolean;
  branch: string;
  remote: string | null;
  dirty: boolean;
  ahead: number;
  behind: number;
  files: GitFileStatus[];
};

export type GitCommitEntry = {
  sha: string;
  shortSha: string;
  author: string;
  email: string;
  date: string;
  subject: string;
};

export type GitPullResult = {
  status: 'up-to-date' | 'fast-forward' | 'merged' | 'conflict-branch' | 'no-remote';
  branch: string;
  sha?: string;
  conflictBranch?: string;
  message: string;
};

export type CoAuthor = {
  name: string;
  email: string;
};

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

export async function mintInstallationToken(config: ServerConfig, repoSlug: string): Promise<string | null> {
  if (!config.githubAppId || !config.githubAppPrivateKey || !REPO_SLUG.test(repoSlug)) return null;
  const cached = tokenCache.get(repoSlug);
  if (cached && cached.expiresAt > Date.now() + 60_000) return cached.token;
  const jwt = createAppJwt(config.githubAppId, config.githubAppPrivateKey);
  const headers = {
    Authorization: `Bearer ${jwt}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'beeson-slides-server',
  };
  let installationId = config.githubAppInstallationId;
  if (!installationId) {
    const instRes = await fetch(`${config.githubApiBase}/repos/${repoSlug}/installation`, { headers });
    if (!instRes.ok) throw new Error(`GitHub App is not installed on ${repoSlug} (${instRes.status})`);
    const inst = (await instRes.json()) as { id?: number };
    if (!inst.id) throw new Error(`GitHub App installation id missing for ${repoSlug}`);
    installationId = String(inst.id);
  }
  const tokRes = await fetch(`${config.githubApiBase}/app/installations/${installationId}/access_tokens`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ repositories: [repoSlug.split('/')[1]] }),
  });
  if (!tokRes.ok) throw new Error(`could not mint GitHub App token (${tokRes.status})`);
  const data = (await tokRes.json()) as { token?: string; expires_at?: string };
  if (!data.token) throw new Error('GitHub App token response missing token');
  const expiresAt = data.expires_at ? Date.parse(data.expires_at) : Date.now() + 30 * 60_000;
  tokenCache.set(repoSlug, { token: data.token, expiresAt });
  return data.token;
}

export function validateRepoInput(repo: string, allowLocal: boolean): { normalized: string; isLocal: boolean } {
  const trimmed = repo.trim();
  if (!trimmed || trimmed.startsWith('-')) throw new Error('invalid repository identifier');
  if (REPO_SLUG.test(trimmed) && !trimmed.includes('..')) return { normalized: trimmed, isLocal: false };
  if (allowLocal && isAbsolute(trimmed)) return { normalized: trimmed, isLocal: true };
  throw new Error('repository must be owner/name');
}

export function validateBranchName(branch: string): string {
  const b = branch.trim() || 'main';
  if (!BRANCH_RE.test(b) || b.includes('..') || b.startsWith('-') || b.startsWith('/') || b.endsWith('/') || b.endsWith('.lock')) {
    throw new Error('invalid branch name');
  }
  return b;
}

function remoteUrlFor(config: ServerConfig, repo: string): { url: string; isLocal: boolean } {
  const parsed = validateRepoInput(repo, config.allowLocalGitRemotes);
  return { url: parsed.isLocal ? parsed.normalized : `${config.githubHost}/${parsed.normalized}.git`, isLocal: parsed.isLocal };
}

async function gitEnv(config: ServerConfig, repo: string | undefined, extra: Record<string, string> = {}): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', ...extra };
  if (repo && REPO_SLUG.test(repo)) {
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

async function runGit(cwd: string, args: string[], env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' }): Promise<{ stdout: string; stderr: string }> {
  return execFileAsync('git', args, { cwd, env, maxBuffer: 16 * 1024 * 1024 });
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

export async function linkGitRepo(dir: string, config: ServerConfig, repo: string, branch = 'main'): Promise<{ repo: string; branch: string }> {
  const { url } = remoteUrlFor(config, repo);
  const safeBranch = validateBranchName(branch);
  ensureProjectGitignore(dir);
  if (!existsSync(join(dir, '.git'))) {
    await runGit(dir, ['init', '-b', safeBranch]);
  }
  const remotes = await runGit(dir, ['remote']).then((r) => r.stdout.split(/\r?\n/).filter(Boolean)).catch(() => [] as string[]);
  if (remotes.includes('origin')) {
    await runGit(dir, ['remote', 'set-url', 'origin', url]);
  } else {
    await runGit(dir, ['remote', 'add', 'origin', url]);
  }
  return { repo: repo.trim(), branch: safeBranch };
}

export async function gitStatus(dir: string, branchHint = 'main'): Promise<GitStatusInfo> {
  if (!existsSync(join(dir, '.git'))) {
    return { initialized: false, branch: branchHint, remote: null, dirty: false, ahead: 0, behind: 0, files: [] };
  }
  const branch = await runGit(dir, ['symbolic-ref', '--short', 'HEAD'])
    .then((r) => r.stdout.trim() || branchHint)
    .catch(() => branchHint);
  const remote = await runGit(dir, ['remote', 'get-url', 'origin'])
    .then((r) => r.stdout.trim() || null)
    .catch(() => null);
  const porcelain = await runGit(dir, ['status', '--porcelain', '-uall']).then((r) => r.stdout);
  const files: GitFileStatus[] = porcelain
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => ({ status: line.slice(0, 2).trim() || 'M', path: line.slice(3).trim() }));
  let ahead = 0;
  let behind = 0;
  const counts = await runGit(dir, ['rev-list', '--left-right', '--count', `HEAD...origin/${branch}`])
    .then((r) => r.stdout.trim())
    .catch(() => '');
  if (counts) {
    const [a, b] = counts.split(/\s+/).map(Number);
    if (Number.isFinite(a)) ahead = a;
    if (Number.isFinite(b)) behind = b;
  }
  return { initialized: true, branch, remote, dirty: files.length > 0, ahead, behind, files };
}

export async function gitDiff(dir: string): Promise<{ diff: string; truncated: boolean }> {
  if (!existsSync(join(dir, '.git'))) return { diff: '', truncated: false };
  const tracked = await runGit(dir, ['diff', 'HEAD']).then((r) => r.stdout).catch(() =>
    runGit(dir, ['diff']).then((r) => r.stdout).catch(() => ''),
  );
  const untracked = await runGit(dir, ['ls-files', '--others', '--exclude-standard'])
    .then((r) => r.stdout.split(/\r?\n/).filter(Boolean))
    .catch(() => [] as string[]);
  const extra = untracked.length ? `\nUntracked files:\n${untracked.map((f) => `+ ${f}`).join('\n')}\n` : '';
  const combined = `${tracked}${extra}`.trim();
  const MAX = 256 * 1024;
  if (combined.length > MAX) return { diff: combined.slice(0, MAX), truncated: true };
  return { diff: combined, truncated: false };
}

export async function gitLog(dir: string, limit = 30): Promise<GitCommitEntry[]> {
  if (!existsSync(join(dir, '.git'))) return [];
  const cap = Math.max(1, Math.min(100, Math.floor(limit)));
  const fmt = '%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%s%x1e';
  const out = await runGit(dir, ['log', `-n`, String(cap), `--pretty=format:${fmt}`])
    .then((r) => r.stdout)
    .catch(() => '');
  return out
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [sha, shortSha, author, email, date, subject] = entry.split('\x1f');
      return { sha, shortSha, author, email, date, subject };
    });
}

export function userGitEmail(user: { login: string; email?: string }): string {
  return user.email && user.email.includes('@') ? user.email : `${user.login}@users.noreply.github.com`;
}

export async function lastCommitTimestampMs(dir: string): Promise<number> {
  if (!existsSync(join(dir, '.git'))) return 0;
  const raw = await runGit(dir, ['log', '-1', '--format=%ct']).then((r) => r.stdout.trim()).catch(() => '');
  const sec = Number(raw);
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0;
}

export function collectCoAuthors(
  dir: string,
  sinceMs: number,
  primaryUser: Pick<UserRecord, 'id' | 'login' | 'name' | 'email'>,
  members: { userId: string; login: string; name: string; email?: string }[],
): CoAuthor[] {
  const historyPath = join(dir, '.session', 'history.jsonl');
  if (!existsSync(historyPath)) return [];
  const byPerson = new Map<string, { name: string; email: string; userId: string }>();
  for (const m of members) {
    byPerson.set(personIdOf(m.userId), { name: m.name, email: userGitEmail(m), userId: m.userId });
  }
  const primaryPerson = personIdOf(primaryUser.id);
  const candidates: string[] = [];
  let open: string[] = [];
  let openAfterCommit = sinceMs === 0;
  const lines = readFileSync(historyPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    if (!line.trim()) continue;
    let entry: { kind?: string; time?: number; authors?: unknown; author?: unknown };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (entry.kind === 'version') {
      open = [];
      if (typeof entry.time !== 'number') continue;
      openAfterCommit = sinceMs === 0 || entry.time >= sinceMs;
      if (entry.time >= sinceMs && Array.isArray(entry.authors)) for (const a of entry.authors) if (typeof a === 'string') candidates.push(a);
    } else if (entry.kind === 'open' && typeof entry.author === 'string') {
      open.push(entry.author);
    }
  }
  if (openAfterCommit) candidates.push(...open);
  const found = new Map<string, CoAuthor>();
  for (const pid of candidates) {
    if (pid === primaryPerson || pid === 'file') continue;
    const member = byPerson.get(pid);
    if (member && !found.has(member.userId)) found.set(member.userId, { name: member.name, email: member.email });
  }
  return [...found.values()];
}

export async function gitCommit(
  dir: string,
  options: { message: string; authorName: string; authorEmail: string; coAuthors?: CoAuthor[] },
): Promise<{ committed: boolean; sha: string | null; message: string }> {
  ensureProjectGitignore(dir);
  if (!existsSync(join(dir, '.git'))) await runGit(dir, ['init', '-b', 'main']);
  await runGit(dir, ['add', '-A']);
  await runGit(dir, ['reset', '-q', '--', '.session', '.slides-sync']).catch(() => {});
  const staged = await runGit(dir, ['diff', '--cached', '--name-only']).then((r) => r.stdout.trim());
  if (!staged) {
    const sha = await runGit(dir, ['rev-parse', 'HEAD']).then((r) => r.stdout.trim()).catch(() => null);
    return { committed: false, sha, message: 'Nothing to commit' };
  }
  const subject = options.message.trim() || `Update slides (${new Date().toISOString().slice(0, 16).replace('T', ' ')})`;
  const trailers = (options.coAuthors ?? []).map((c) => `Co-authored-by: ${c.name} <${c.email}>`);
  const fullMessage = trailers.length ? `${subject}\n\n${trailers.join('\n')}` : subject;
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: options.authorName,
    GIT_AUTHOR_EMAIL: options.authorEmail,
    GIT_COMMITTER_NAME: options.authorName,
    GIT_COMMITTER_EMAIL: options.authorEmail,
  };
  await runGit(dir, ['commit', '-m', fullMessage], env);
  const sha = await runGit(dir, ['rev-parse', 'HEAD']).then((r) => r.stdout.trim());
  return { committed: true, sha, message: subject };
}

export async function gitPush(dir: string, config: ServerConfig, repo: string, branch: string): Promise<{ branch: string; sha: string }> {
  const safeBranch = validateBranchName(branch);
  const env = await gitEnv(config, repo);
  await runGit(dir, ['push', '-u', 'origin', `HEAD:refs/heads/${safeBranch}`], env);
  const sha = await runGit(dir, ['rev-parse', 'HEAD']).then((r) => r.stdout.trim());
  return { branch: safeBranch, sha };
}

export async function gitFetch(dir: string, config: ServerConfig, repo: string, branch: string): Promise<void> {
  if (!existsSync(join(dir, '.git'))) return;
  const safeBranch = validateBranchName(branch);
  const env = await gitEnv(config, repo);
  await runGit(dir, ['fetch', 'origin', `+refs/heads/${safeBranch}:refs/remotes/origin/${safeBranch}`], env);
}

export async function gitPullSafe(
  dir: string,
  config: ServerConfig,
  options: { repo: string; branch: string; authorName: string; authorEmail: string; coAuthors?: CoAuthor[]; session?: ProjectSession },
): Promise<GitPullResult> {
  const safeBranch = validateBranchName(options.branch);
  if (!existsSync(join(dir, '.git'))) {
    return { status: 'no-remote', branch: safeBranch, message: 'Git repository is not initialized' };
  }
  const env = await gitEnv(config, options.repo, {
    GIT_AUTHOR_NAME: options.authorName,
    GIT_AUTHOR_EMAIL: options.authorEmail,
    GIT_COMMITTER_NAME: options.authorName,
    GIT_COMMITTER_EMAIL: options.authorEmail,
  });

  try {
    await runGit(dir, ['fetch', 'origin', safeBranch], env);
  } catch (e) {
    const msg = (e as Error).message || '';
    if (/couldn't find remote ref/i.test(msg)) {
      return { status: 'up-to-date', branch: safeBranch, message: `Remote branch ${safeBranch} does not exist yet` };
    }
    throw e;
  }

  const remoteSha = await runGit(dir, ['rev-parse', 'FETCH_HEAD']).then((r) => r.stdout.trim());
  const localSha = await runGit(dir, ['rev-parse', 'HEAD']).then((r) => r.stdout.trim()).catch(() => '');
  const status = await gitStatus(dir, safeBranch);

  if (!localSha) {
    if (!status.dirty) {
      await runGit(dir, ['checkout', '-B', safeBranch, 'FETCH_HEAD'], env);
      return { status: 'fast-forward', branch: safeBranch, sha: remoteSha, message: 'Checked out remote branch' };
    }
    const committed = await gitCommit(dir, {
      message: 'Save local slides before syncing remote',
      authorName: options.authorName,
      authorEmail: options.authorEmail,
      coAuthors: options.coAuthors,
    });
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const conflictBranch = `slides-conflict-${stamp}-${randomBytes(2).toString('hex')}`;
    await runGit(dir, ['branch', conflictBranch, committed.sha!], env);
    await runGit(dir, ['push', 'origin', `refs/heads/${conflictBranch}:refs/heads/${conflictBranch}`], env).catch(() => {});
    return {
      status: 'conflict-branch',
      branch: safeBranch,
      conflictBranch,
      sha: committed.sha ?? undefined,
      message: `Remote history differed from uninitialized local files. Preserved local state on branch ${conflictBranch} without adding conflict markers.`,
    };
  }

  if (status.dirty) {
    await gitCommit(dir, {
      message: 'Save local edits before pull',
      authorName: options.authorName,
      authorEmail: options.authorEmail,
      coAuthors: options.coAuthors,
    });
  }
  const headSha = await runGit(dir, ['rev-parse', 'HEAD']).then((r) => r.stdout.trim());
  if (headSha === remoteSha) {
    return { status: 'up-to-date', branch: safeBranch, sha: headSha, message: 'Already up to date' };
  }

  const remoteIsAncestor = await runGit(dir, ['merge-base', '--is-ancestor', remoteSha, headSha]).then(() => true, () => false);
  if (remoteIsAncestor) {
    return { status: 'up-to-date', branch: safeBranch, sha: headSha, message: 'Local branch is ahead of remote' };
  }

  const localIsAncestor = await runGit(dir, ['merge-base', '--is-ancestor', headSha, remoteSha]).then(() => true, () => false);
  if (localIsAncestor) {
    await runGit(dir, ['merge', '--ff-only', remoteSha], env);
    if (options.session) await options.session.disk.nudge();
    return { status: 'fast-forward', branch: safeBranch, sha: remoteSha, message: 'Fast-forwarded to remote' };
  }

  let mergeTreeOk = false;
  let mergedTree = '';
  try {
    const res = await runGit(dir, ['merge-tree', '--write-tree', headSha, remoteSha], env);
    mergedTree = res.stdout.split(/\r?\n/)[0].trim();
    mergeTreeOk = /^[0-9a-f]{40}$/i.test(mergedTree);
  } catch {
    mergeTreeOk = false;
  }

  if (mergeTreeOk) {
    const commitRes = await runGit(
      dir,
      ['commit-tree', mergedTree, '-p', headSha, '-p', remoteSha, '-m', `Merge origin/${safeBranch} into ${safeBranch}`],
      env,
    );
    const mergeSha = commitRes.stdout.trim();
    await runGit(dir, ['reset', '--hard', mergeSha], env);
    if (options.session) await options.session.disk.nudge();
    return { status: 'merged', branch: safeBranch, sha: mergeSha, message: `Merged remote ${safeBranch} cleanly` };
  }

  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const conflictBranch = `slides-conflict-${stamp}-${randomBytes(2).toString('hex')}`;
  await runGit(dir, ['branch', conflictBranch, headSha], env);
  await runGit(dir, ['push', 'origin', `refs/heads/${conflictBranch}:refs/heads/${conflictBranch}`], env).catch(() => {});
  return {
    status: 'conflict-branch',
    branch: safeBranch,
    conflictBranch,
    sha: headSha,
    message: `Pull conflicted with remote ${safeBranch}. Saved local state to ${conflictBranch} without modifying live index.html.`,
  };
}

export async function gitCommitAndSync(
  dir: string,
  config: ServerConfig,
  options: { repo: string; branch: string; message: string; authorName: string; authorEmail: string; coAuthors?: CoAuthor[]; session?: ProjectSession },
): Promise<{ commit: { committed: boolean; sha: string | null; message: string }; pull: GitPullResult; pushed: boolean }> {
  const commit = await gitCommit(dir, {
    message: options.message,
    authorName: options.authorName,
    authorEmail: options.authorEmail,
    coAuthors: options.coAuthors,
  });
  const pull = await gitPullSafe(dir, config, options);
  let pushed = false;
  if (pull.status !== 'conflict-branch' && pull.status !== 'no-remote') {
    await gitPush(dir, config, options.repo, options.branch);
    pushed = true;
  }
  return { commit, pull, pushed };
}

type BackupSchedule = {
  repo: string;
  branch: string;
  minutes: number;
};

export class GitAutoBackup {
  private readonly config: ServerConfig;
  private readonly pool: ProjectPool;
  private readonly log: (message: string) => void;
  private readonly schedules = new Map<string, BackupSchedule>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly lastRun = new Map<string, number>();
  private busy = false;

  constructor(config: ServerConfig, pool: ProjectPool, log: (message: string) => void = () => {}) {
    this.config = config;
    this.pool = pool;
    this.log = log;
  }

  configure(projectId: string, schedule: BackupSchedule | null): void {
    if (!schedule || !schedule.repo || schedule.minutes <= 0) {
      this.schedules.delete(projectId);
      return;
    }
    this.schedules.set(projectId, schedule);
  }

  start(intervalMs = 60_000): void {
    if (this.timer || intervalMs <= 0) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async tick(now = Date.now()): Promise<string[]> {
    if (this.busy) return [];
    this.busy = true;
    const ran: string[] = [];
    try {
      for (const [projectId, schedule] of this.schedules.entries()) {
        const prev = this.lastRun.get(projectId) ?? 0;
        if (now - prev < schedule.minutes * 60_000) continue;
        const dir = this.pool.projectDir(projectId);
        if (!existsSync(join(dir, '.git'))) continue;
        if (this.pool.isLoaded(projectId)) await this.pool.flushIfLoaded(projectId);
        const status = await gitStatus(dir, schedule.branch).catch(() => null);
        if (!status || !status.dirty || !status.remote) continue;
        this.lastRun.set(projectId, now);
        try {
          await gitCommitAndSync(dir, this.config, {
            repo: schedule.repo,
            branch: schedule.branch,
            message: `Auto-backup slides (${new Date(now).toISOString().slice(0, 16).replace('T', ' ')})`,
            authorName: 'Slides Auto-Backup',
            authorEmail: 'slides-bot@users.noreply.github.com',
          });
          ran.push(projectId);
        } catch (e) {
          this.log(`auto-backup failed for ${projectId}: ${(e as Error).message}`);
        }
      }
    } finally {
      this.busy = false;
    }
    return ran;
  }
}
