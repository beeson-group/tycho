import { outlivesPage } from '../../../src/session/client/transport.ts';
import type { Mark } from './desktop-labels.ts';

export type User = {
  id: string;
  login: string;
  name: string;
  email?: string;
  avatarUrl?: string;
  role: 'admin' | 'member';
  status: 'active' | 'disabled';
};

export type CliToken = { id: string; name: string; expired: boolean; createdAt: number; lastUsedAt?: number };

export type LogoName = keyof typeof import('../../../src/layout.mjs').LOGO_LABELS;

export type Logos = { logos: Record<LogoName, string>; member: boolean };

export type ProjectRole = 'owner' | 'editor' | 'viewer';

export type Project = {
  id: string;
  slug: string;
  title: string;
  kind: 'talk' | 'poster';
  ownerId: string;
  themeVersion: string;
  showLinkEnabled: boolean;
  showLinkToken?: string;
  githubRepo?: string;
  githubBranch?: string;
  autoBackupMinutes?: number;
  sizeBytes: number;
  updatedAt: number;
  role: ProjectRole;
  thumbRev?: string | null;
  folder?: string;
  mark?: Mark;
  saved?: Saved | null;
  thumbOld?: string | null;
  owner: { name: string; avatarUrl?: string };
  shared: boolean;
  present: { name: string; color: number; avatarUrl?: string }[];
};

export type DeviceSettings = { location: string; name: string; autoBackupMinutes: number };
export type Repository = { repo: string; time: number; private?: boolean };

export type Repositories = { owner: string; repositories: Repository[] };
export type Covers = { cover: number; slides: { slide: string; at: string; old?: string | null }[] };

export type DeletedProject = { id: string; title: string; deletedAt: number };

export type ListedProject = Pick<Project, 'id' | 'title' | 'kind' | 'ownerId' | 'themeVersion' | 'updatedAt'> & {
  createdAt: number;
  ownerName: string;
  ownerLogin: string;
  sharedWith: { id: string; name: string; login: string }[];
};

export type ProjectLaunch = { deckOrigin: string; showLinkUrl: string | null; ticket: string };

export type PreloadedProject = { project: Project; deckOrigin: string; showLinkUrl: string | null; ticket: string; issuedAt: number };

export type PendingInvite = {
  projectId: string;
  slug: string;
  title: string;
  kind: 'talk' | 'poster';
  role: 'owner' | 'editor' | 'viewer';
  invitedBy: string;
  inviterAvatarUrl?: string;
  createdAt: number;
};

export type Member = {
  userId: string;
  login: string;
  name: string;
  avatarUrl?: string;
  role: 'owner' | 'editor' | 'viewer';
  status: 'pending' | 'accepted';
};

export type Person = Pick<Member, 'login' | 'name' | 'avatarUrl'>;

export type FileEntry = {
  path: string;
  size: number;
  mtimeMs: number;
  kind: 'deck' | 'tex' | 'bib' | (typeof import('../../../src/layout.mjs').FOLDERS)[number] | 'other';
};

export type AppConfig = {
  githubEnabled: boolean;
  devAuth: boolean;
  currentThemeVersion: string;
  availableThemeVersions: string[];
  limits: {
    idleEvictMs: number;
    exportConcurrency: number;
    warmChromeTabs: number;
    uploadMaxBytes: number;
    projectWarnBytes: number;
  };
};

export type GitStatusInfo = {
  initialized: boolean;
  branch: string;
  remote: string | null;
  dirty: boolean;
  ahead: number;
  behind: number;
  staged: boolean;
  files: { path: string; status: string }[];
};

export type GitCommitEntry = {
  hash: string;
  authorName: string;
  date: string;
  subject: string;
  person: string | null;
  agent: string | null;
  auto: boolean;
  pushed: boolean;
};

export type GitConflicts = {
  sha: string;
  person: string | null;
  authorName: string;
  date: string;
  slides: { slide: number; number: number }[];
  files: string[];
};

export type Saved = 'saved' | 'waiting' | 'unsaved' | 'failed';

export type FileVersion = { size: number; text: string | null };

export type GitPullResult = {
  status: 'up-to-date' | 'fast-forward' | 'merged' | 'conflict' | 'no-remote';
  branch: string;
  sha?: string;
  conflicts?: number;
  message: string;
};

export type ExportJob = {
  id: string;
  projectId: string;
  format: 'pdf' | 'pptx' | 'single' | 'zip';
  mode: 'dark' | 'light';
  status: 'queued' | 'running' | 'done' | 'failed' | 'expired';
  progress: number;
  message?: string;
  fileName?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
};

export class HttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const unauthorized = new Set<() => void>();

export function onUnauthorized(fn: () => void): () => void {
  unauthorized.add(fn);
  return () => unauthorized.delete(fn);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method ?? 'GET').toUpperCase();
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init.body && typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}),
      ...(method === 'GET' || method === 'HEAD' ? {} : { 'X-Slides-App': '1' }),
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) for (const fn of unauthorized) fn();
    const msg = (data as { error?: string } | null)?.error || `Request failed (${res.status})`;
    throw new HttpError(msg, res.status);
  }
  return data as T;
}

export async function copyText(text: string): Promise<void> {
  if (!navigator.clipboard?.writeText) throw new Error('This browser does not allow copying here, select the text and copy it by hand');
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    throw new Error('The text could not be copied, select it and copy it by hand');
  }
}

export const api = {
  getLogos: () => request<Logos>('/api/logos'),
  setLogo: (name: LogoName, choice: string) => request<Logos>(`/api/logos/${name}`, { method: 'POST', body: JSON.stringify({ choice }) }),
  uploadLogo: (name: LogoName, file: File) => request<Logos>(`/api/logos/${name}?name=${encodeURIComponent(file.name)}`, { method: 'PUT', body: file }),
  config: () => request<AppConfig>('/api/config'),
  me: () => request<{ user: User | null; signedIn?: boolean }>('/api/auth/me'),
  devLogin: (body: { login: string; name?: string; inviteToken?: string; isOrgMember?: boolean }) =>
    request<{ user: User }>('/api/auth/dev-login', { method: 'POST', body: JSON.stringify(body) }),
  logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
  listCliTokens: () => request<{ tokens: CliToken[]; defaultName: string }>('/api/auth/cli-tokens'),
  createCliToken: (name: string) => request<{ id: string; token: string }>('/api/auth/cli-tokens', { method: 'POST', body: JSON.stringify({ name }) }),
  revokeCliToken: (id: string) => request<{ ok: true }>(`/api/auth/cli-tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  deviceSettings: () => request<DeviceSettings>('/api/device'),
  hasGit: (id: string) => request<{ git: boolean; untrusted?: string }>(`/api/projects/${encodeURIComponent(id)}/git`),
  trustFolder: (id: string) => request<{ git: boolean }>(`/api/projects/${encodeURIComponent(id)}/git/trust`, { method: 'POST', body: '{}' }),
  changeDeviceSettings: (change: Partial<DeviceSettings>) => request<DeviceSettings>('/api/device', { method: 'PATCH', body: JSON.stringify(change) }),
  signIn: () => request('/api/device/sign-in', { method: 'POST' }),
  signOut: () => request('/api/device/sign-out', { method: 'POST' }),
  saved: (again: boolean) => request<Record<string, Saved | null>>(`/api/device/saved${again ? '?again' : ''}`),
  openFolder: (folder: string) => request<{ id: string; mark?: Mark }>('/api/device/open', { method: 'POST', body: JSON.stringify({ folder }) }),
  cloneRepository: (repo: string, folder: string, signal: AbortSignal) =>
    request<{ id: string }>('/api/device/clone', { method: 'POST', body: JSON.stringify({ repo, folder }), signal }),
  deviceRepositories: (query: string) => request<Repositories>(`/api/device/repositories?q=${encodeURIComponent(query)}`),
  moveProject: (id: string, to: string) =>
    request<{ folder: string }>(`/api/projects/${encodeURIComponent(id)}/move`, { method: 'POST', body: JSON.stringify({ to }) }),

  dashboard: () =>
    request<{ projects: Project[]; launches?: Record<string, ProjectLaunch>; pendingInvites: PendingInvite[]; deleted: DeletedProject[]; currentThemeVersion: string; arriving?: boolean }>('/api/projects'),
  createProject: (body: { title: string; kind?: 'talk' | 'poster'; template?: 'blank' | 'demo' }) =>
    request<{ project: Project }>('/api/projects', { method: 'POST', body: JSON.stringify(body) }),
  getProject: (id: string) =>
    request<{
      project: Project;
      deckOrigin: string;
      showLinkUrl: string | null;
      currentThemeVersion: string;
      upgradeAvailable: boolean;
      sizeWarning: boolean;
      projectWarnBytes: number;
    }>(
      `/api/projects/${encodeURIComponent(id)}`,
    ),
  updateProject: (id: string, body: { title?: string }) =>
    request<{ project: Project }>(`/api/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteProject: (id: string) => request<{ ok: true }>(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  restoreProject: (id: string) => request<{ ok: true }>(`/api/projects/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  slides: (id: string, mode: 'dark' | 'light') => request<Covers>(`/api/projects/${encodeURIComponent(id)}/slides?mode=${mode}`),
  setCover: (id: string, slide: string) =>
    request<{ ok: true }>(`/api/projects/${encodeURIComponent(id)}/cover`, { method: 'PUT', body: JSON.stringify({ slide }) }),
  duplicateProject: (id: string, title?: string) =>
    request<{ project: Project }>(`/api/projects/${encodeURIComponent(id)}/duplicate`, { method: 'POST', body: JSON.stringify({ title }) }),

  respondInvite: (projectId: string, action: 'accept' | 'decline') =>
    request<{ status: string }>(`/api/projects/${encodeURIComponent(projectId)}/invite/respond`, { method: 'POST', body: JSON.stringify({ action }) }),
  people: () => request<{ people: Person[] }>('/api/people'),
  listMembers: (projectId: string) => request<{ members: Member[] }>(`/api/projects/${encodeURIComponent(projectId)}/shares`),
  shareProject: (projectId: string, login: string, role: 'editor' | 'viewer') =>
    request<{ status: string }>(`/api/projects/${encodeURIComponent(projectId)}/shares`, { method: 'POST', body: JSON.stringify({ login, role }) }),
  revokeMember: (projectId: string, userId: string) =>
    request<{ ok: true }>(`/api/projects/${encodeURIComponent(projectId)}/shares/${encodeURIComponent(userId)}`, { method: 'DELETE' }),
  setShowLink: (projectId: string, enabled: boolean) =>
    request<{ showLinkEnabled: boolean; showLinkToken: string | null; url: string | null }>(
      `/api/projects/${encodeURIComponent(projectId)}/show-link`,
      { method: 'POST', body: JSON.stringify({ enabled }) },
    ),

  previewUpgrade: (projectId: string) =>
    request<{ currentVersion: string; targetVersion: string; hits: { rule: string; count: number }[] }>(
      `/api/projects/${encodeURIComponent(projectId)}/theme-upgrade`,
    ),
  runUpgrade: (projectId: string, targetVersion: string) =>
    request<{ previousVersion: string; themeVersion: string; hits: { rule: string; count: number }[]; texUpdated: boolean }>(
      `/api/projects/${encodeURIComponent(projectId)}/theme-upgrade`,
      { method: 'POST', body: JSON.stringify({ targetVersion }) },
    ),

  listFiles: (projectId: string) =>
    request<{ files: FileEntry[]; folders: string[]; sizeBytes: number; sizeWarning: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/files`),
  readFile: (projectId: string, path: string) =>
    request<{ path: string; isText: boolean; size: number; version: string; text?: string; base64?: string }>(
      `/api/projects/${encodeURIComponent(projectId)}/files/${path.split('/').map(encodeURIComponent).join('/')}`,
    ),
  writeFile: (projectId: string, path: string, content: string | Blob, expectedVersion?: string) =>
    request<{ ok: true; path: string; size: number }>(
      `/api/projects/${encodeURIComponent(projectId)}/files/${path.split('/').map(encodeURIComponent).join('/')}`,
      { method: 'PUT', body: content, headers: expectedVersion ? { 'If-Match': expectedVersion } : {}, keepalive: typeof content === 'string' && outlivesPage(content) },
    ),
  createFile: (projectId: string, path: string, content: Blob) =>
    request<{ ok: true; path: string; size: number }>(`/api/projects/${encodeURIComponent(projectId)}/files/${path.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'PUT',
      body: content,
      headers: { 'x-slides-expected-sha256': 'absent' },
    }),
  makeFolder: (projectId: string, path: string) =>
    request<{ ok: true; path: string }>(`/api/projects/${encodeURIComponent(projectId)}/folders`, { method: 'POST', body: JSON.stringify({ path }) }),
  renameFolder: (projectId: string, from: string, to: string) =>
    request<{ ok: true; from: string; to: string }>(`/api/projects/${encodeURIComponent(projectId)}/folders-rename`, { method: 'POST', body: JSON.stringify({ from, to }) }),
  deleteFolder: (projectId: string, path: string) =>
    request<{ ok: true }>(`/api/projects/${encodeURIComponent(projectId)}/folders/${path.split('/').map(encodeURIComponent).join('/')}`, { method: 'DELETE' }),
  zipUrl: (projectId: string, path: string) => `/api/projects/${encodeURIComponent(projectId)}/zip/${path.split('/').map(encodeURIComponent).join('/')}`,
  rawFileUrl: (projectId: string, path: string) =>
    `/api/projects/${encodeURIComponent(projectId)}/files/${path.split('/').map(encodeURIComponent).join('/')}?raw=1`,
  createProjectTicket: (projectId: string) =>
    request<{ ticket: string; launchUrl: string }>(`/api/projects/${encodeURIComponent(projectId)}/ticket`, { method: 'POST' }),
  renameFile: (projectId: string, from: string, to: string) =>
    request<{ ok: true; from: string; to: string }>(`/api/projects/${encodeURIComponent(projectId)}/files-rename`, {
      method: 'POST',
      body: JSON.stringify({ from, to }),
    }),
  deleteFile: (projectId: string, path: string) =>
    request<{ ok: true }>(`/api/projects/${encodeURIComponent(projectId)}/files/${path.split('/').map(encodeURIComponent).join('/')}`, {
      method: 'DELETE',
    }),
  transferSlide: (targetProjectId: string, sourceProjectId: string, slideHtml: string) =>
    request<{ slideHtml: string; copiedMedia: { from: string; to: string }[]; copiedFigures: { from: string; to: string }[]; addedCitations: string[]; addedMacros: string[]; ownFiles: { classes: string[]; styles: string[]; scripts: string[] } | null }>(
      `/api/projects/${encodeURIComponent(targetProjectId)}/transfer-slide`,
      { method: 'POST', body: JSON.stringify({ sourceProjectId, slideHtml }) },
    ),

  listExports: (projectId: string) => request<{ jobs: ExportJob[] }>(`/api/projects/${encodeURIComponent(projectId)}/exports`),
  exportAgain: (projectId: string, jobId: string) =>
    request<{ job: ExportJob }>(`/api/projects/${encodeURIComponent(projectId)}/exports/${encodeURIComponent(jobId)}/again`, { method: 'POST' }),
  startExport: (projectId: string, format: 'pdf' | 'pptx' | 'single' | 'zip', mode: 'dark' | 'light', to?: string) =>
    request<{ job: ExportJob }>(`/api/projects/${encodeURIComponent(projectId)}/exports`, { method: 'POST', body: JSON.stringify({ format, mode, to }) }),

  gitStatus: (projectId: string, fetch = false) =>
    request<{
      status: GitStatusInfo;
      inProgress: string | null;
      looseCommits: boolean;
      backupError: string | null;
      conflicts: GitConflicts | null;
      fetchError: string | null;
      offline: boolean;
      githubRepo: string | null;
      githubUrl: string | null;
      githubBranch: string;
      autoBackupMinutes: number;
      githubAppEnabled: boolean;
    }>(`/api/projects/${encodeURIComponent(projectId)}/git/status${fetch ? '?fetch=1' : ''}`),
  gitDiff: (projectId: string) => request<{ diff: string; truncated: boolean }>(`/api/projects/${encodeURIComponent(projectId)}/git/diff`),
  gitLog: (projectId: string) => request<{ commits: GitCommitEntry[] }>(`/api/projects/${encodeURIComponent(projectId)}/git/log?limit=100`),
  gitBranches: (projectId: string) => request<{ branches: string[] }>(`/api/projects/${encodeURIComponent(projectId)}/git/branches`),
  gitDeck: (projectId: string, ref: string) => request<{ text: string }>(`/api/projects/${encodeURIComponent(projectId)}/git/deck?ref=${encodeURIComponent(ref)}`),
  gitFile: (projectId: string, sha: string, path: string) =>
    request<Record<'current' | 'github', FileVersion | null>>(`/api/projects/${encodeURIComponent(projectId)}/git/file?${new URLSearchParams({ sha, path })}`),
  gitResolve: (projectId: string, body: { sha: string; slide?: number; path?: string; use: string }) =>
    request<{ conflicts: GitConflicts | null }>(`/api/projects/${encodeURIComponent(projectId)}/git/resolve`, { method: 'POST', body: JSON.stringify(body) }),
  gitRepositories: (projectId: string, query: string) =>
    request<Repositories>(`/api/projects/${encodeURIComponent(projectId)}/git/repositories?q=${encodeURIComponent(query)}`),
  gitLink: (projectId: string, body: { repo: string; branch?: string; autoBackupMinutes?: number }) =>
    request<{ githubRepo: string | null; githubBranch: string; autoBackupMinutes: number; status: GitStatusInfo }>(
      `/api/projects/${encodeURIComponent(projectId)}/git/link`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  gitUnlink: (projectId: string) =>
    request<{ githubRepo: null; githubBranch: string; autoBackupMinutes: number; status: GitStatusInfo }>(`/api/projects/${encodeURIComponent(projectId)}/git/unlink`, {
      method: 'POST',
      body: '{}',
    }),
  gitCommit: (projectId: string, body: { message?: string; mergeMessage?: string; sync?: boolean }) =>
    request<{ commit: { committed: boolean; sha: string | null; message: string }; pull?: GitPullResult; pushed?: boolean; pushError?: string; status: GitStatusInfo }>(
      `/api/projects/${encodeURIComponent(projectId)}/git/commit`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  gitPull: (projectId: string) =>
    request<{ pull: GitPullResult; status: GitStatusInfo }>(`/api/projects/${encodeURIComponent(projectId)}/git/pull`, { method: 'POST', body: '{}' }),
  gitPush: (projectId: string) =>
    request<{ pushed: { branch: string; sha: string }; status: GitStatusInfo }>(`/api/projects/${encodeURIComponent(projectId)}/git/push`, {
      method: 'POST',
      body: '{}',
    }),

  adminUsers: () => request<{ users: User[] }>('/api/admin/users'),
  adminSetUserStatus: (userId: string, status: 'active' | 'disabled') =>
    request<{ ok: true }>(`/api/admin/users/${encodeURIComponent(userId)}/status`, { method: 'POST', body: JSON.stringify({ status }) }),
  adminProjects: () => request<{ projects: ListedProject[] }>('/api/admin/projects'),
  adminReassign: (projectId: string, newOwnerId: string) =>
    request<{ ok: true }>(`/api/admin/projects/${encodeURIComponent(projectId)}/reassign`, { method: 'POST', body: JSON.stringify({ newOwnerId }) }),
  adminAllowlist: () => request<{ allowlist: { id: string; login: string; note?: string; createdAt: number }[] }>('/api/admin/allowlist'),
  adminAddAllowlist: (login: string, note?: string) =>
    request<{ id: string }>('/api/admin/allowlist', { method: 'POST', body: JSON.stringify({ login, note }) }),
  adminRemoveAllowlist: (id: string) => request<{ ok: true }>(`/api/admin/allowlist/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminInvites: () => request<{ invites: { id: string; token: string; maxUses: number; usedCount: number; revoked: boolean; createdAt: number }[] }>('/api/admin/invites'),
  adminCreateInvite: (maxUses: number, expiresInDays?: number) =>
    request<{ id: string; token: string; url: string }>('/api/admin/invites', { method: 'POST', body: JSON.stringify({ maxUses, expiresInDays }) }),
  adminRevokeInvite: (id: string) => request<{ ok: true }>(`/api/admin/invites/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
