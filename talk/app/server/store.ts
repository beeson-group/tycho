import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { cleanStem, type ProjectKind } from '../../src/edit/project.ts';
import { capped, CLI_TOKEN_EXPIRED, cliTokenExpired, expired, MAX_NAME, MAX_NOTE, MAX_OPEN_INVITES, MAX_TALKS, MAX_TITLE, newCliTokenName, onDisk, restorable, STORAGE_FULL } from './limits.ts';
import type { Role } from '../../src/session/protocol.ts';

export type UserRecord = {
  id: string;
  provider: 'github' | 'cas' | 'local';
  externalId: string;
  login: string;
  name: string;
  email?: string;
  avatarUrl?: string;
  role: 'admin' | 'member';
  status: 'active' | 'disabled';
  createdAt: number;
  lastLoginAt: number;
  isOrgMember?: boolean;
  logos?: { lockup?: string; logo?: string };
  account?: number;
  storageLimitBytes?: number;
};

export type DeviceProfile = { id: number; login: string; name: string; email: string; avatarUrl: string };

export type ProjectRecord = {
  id: string;
  slug: string;
  title: string;
  kind: ProjectKind;
  ownerId: string;
  themeVersion: string;
  showLinkEnabled: boolean;
  showLinkToken?: string;
  githubRepo?: string;
  githubBranch?: string;
  autoBackupMinutes?: number;
  archived: boolean;
  deletedAt?: number;
  createdAt: number;
  updatedAt: number;
};

export type ListedProject = Pick<ProjectRecord, 'id' | 'title' | 'kind' | 'ownerId' | 'themeVersion' | 'createdAt' | 'updatedAt'> & {
  ownerName: string;
  ownerLogin: string;
  sharedWith: { id: string; name: string; login: string }[];
};

export type ShownProject = Pick<ProjectRecord, 'id' | 'slug' | 'title' | 'kind' | 'themeVersion' | 'showLinkEnabled'>;

export type ProjectAccess = { project: ProjectRecord; role: Exclude<Role, 'show'>; user: UserRecord };

export type ProjectWithRole = ProjectRecord & { role: Exclude<Role, 'show'> };

export type TalkPerson = Pick<UserRecord, 'id' | 'name' | 'avatarUrl'>;

export type DeletedProject = Pick<ProjectRecord, 'id' | 'title' | 'kind'> & { deletedAt: number };

export type Dashboard = { projects: (ProjectWithRole & { people: TalkPerson[] })[]; pendingInvites: PendingInvite[]; deleted: DeletedProject[] };

export type PendingInvite = {
  projectId: string;
  slug: string;
  title: string;
  kind: ProjectKind;
  role: 'owner' | 'editor' | 'viewer';
  invitedBy: string;
  inviterAvatarUrl?: string;
  createdAt: number;
};

export type MemberSummary = {
  userId: string;
  login: string;
  name: string;
  avatarUrl?: string;
  role: 'owner' | 'editor' | 'viewer';
  status: 'pending' | 'accepted';
};

export type AllowlistRecord = {
  id: string;
  login: string;
  addedBy: string;
  note?: string;
  createdAt: number;
};

export type InviteRecord = {
  id: string;
  token: string;
  createdBy: string;
  maxUses: number;
  usedCount: number;
  expiresAt?: number;
  revoked: boolean;
  createdAt: number;
};

export type CliTokenSummary = {
  id: string;
  name: string;
  expired: boolean;
  createdAt: number;
  lastUsedAt?: number;
};

export type ExportJobRecord = {
  id: string;
  projectId: string;
  userId: string;
  format: 'pdf' | 'pptx' | 'single' | 'zip';
  mode: 'dark' | 'light';
  status: 'queued' | 'running' | 'done' | 'failed';
  progress: number;
  message?: string;
  fileName?: string;
  error?: string;
  createdAt: number;
  updatedAt: number;
};

export type OAuthAuthInput = {
  provider: 'github' | 'cas' | 'local';
  externalId: string;
  login: string;
  name: string;
  email?: string;
  avatarUrl?: string;
  isOrgMember?: boolean;
  isBootstrapAdmin: boolean;
  isAdminLogin?: boolean;
  inviteToken?: string;
  sessionTokenHash: string;
  sessionExpiresAt: number;
};

export type AccountStorage = { ownerId: string; ofLab: boolean; limitBytes?: number; projectIds: string[] };

export const isOfLab = (user: Pick<UserRecord, 'role' | 'isOrgMember'>): boolean => user.role === 'admin' || user.isOrgMember !== false;

export type GitBinding = { repo: string | null; branch: string; minutes: number };

export type ScheduledBackup = {
  projectId: string;
  slug: string;
  themeVersion: string;
  repo: string;
  branch: string;
  minutes: number;
  members: { userId: string; login: string; name: string }[];
  owner: { login: string; role: string } | null;
};

export interface AppStore {
  authenticateOAuth(input: OAuthAuthInput): Promise<{ user: UserRecord }>;
  whoami(tokenHash: string): Promise<UserRecord | null>;
  touchCliToken(tokenHash: string): Promise<void>;
  signOut(tokenHash: string): Promise<void>;
  setLogo(tokenHash: string, name: 'lockup' | 'logo', choice: string): Promise<void>;
  storageOf(projectOrUserId: string): Promise<AccountStorage | null>;
  setStorageLimit(userId: string, limitBytes: number): Promise<void>;
  createCliToken(sessionTokenHash: string, cliTokenHash: string, name: string): Promise<{ id: string }>;
  listCliTokens(tokenHash: string): Promise<CliTokenSummary[]>;
  revokeCliToken(tokenHash: string, id: string): Promise<void>;

  listDashboard(tokenHash: string): Promise<Dashboard>;
  getAccess(tokenHash: string, projectId: string): Promise<ProjectAccess | null>;
  getAccessForUser(userId: string, projectId: string): Promise<ProjectAccess | null>;
  getByShowToken(showToken: string): Promise<ShownProject | null>;
  createProject(tokenHash: string, input: { slug: string; title: string; kind: ProjectKind; themeVersion: string }): Promise<ProjectRecord>;
  updateProject(
    tokenHash: string,
    projectId: string,
    patch: { title?: string },
  ): Promise<ProjectRecord>;
  setGitBinding(projectId: string, binding: GitBinding): Promise<void>;
  setThemeVersion(projectId: string, themeVersion: string): Promise<string | null>;
  touchProject(projectId: string): Promise<void>;
  listScheduledBackups(): Promise<ScheduledBackup[]>;
  scheduledBackup(projectId: string): Promise<ScheduledBackup | null>;
  deleteProject(tokenHash: string, projectId: string): Promise<void>;
  restoreProject(tokenHash: string, projectId: string): Promise<void>;
  listExpiredProjects(): Promise<string[]>;
  forgetProject(projectId: string): Promise<void>;
  rollbackProjectCreation(projectId: string): Promise<void>;
  shareProject(tokenHash: string, projectId: string, targetLogin: string, role: 'editor' | 'viewer'): Promise<{ status: string; targetUserId: string }>;
  respondInvite(tokenHash: string, projectId: string, action: 'accept' | 'decline'): Promise<{ status: 'accepted' | 'declined' }>;
  revokeMember(tokenHash: string, projectId: string, targetUserId: string): Promise<{ revokedBy: string }>;
  listMembers(tokenHash: string, projectId: string): Promise<MemberSummary[]>;
  setShowLink(tokenHash: string, projectId: string, enabled: boolean, token?: string): Promise<{ showLinkEnabled: boolean; showLinkToken: string | null }>;

  listUsers(tokenHash: string): Promise<UserRecord[]>;
  listAllProjects(tokenHash: string): Promise<ListedProject[]>;
  setUserStatus(tokenHash: string, targetUserId: string, status: 'active' | 'disabled'): Promise<{ by: string }>;
  reassignProjectOwner(tokenHash: string, projectId: string, newOwnerId: string): Promise<void>;
  listAllowlist(tokenHash: string): Promise<AllowlistRecord[]>;
  addAllowlist(tokenHash: string, login: string, note?: string): Promise<{ id: string }>;
  removeAllowlist(tokenHash: string, id: string): Promise<void>;
  listInvites(tokenHash: string): Promise<InviteRecord[]>;
  createInvite(tokenHash: string, token: string, maxUses: number, expiresAt?: number): Promise<{ id: string; token: string }>;
  revokeInvite(tokenHash: string, id: string): Promise<void>;

  enqueueExport(tokenHash: string, projectId: string, format: 'pdf' | 'pptx' | 'single' | 'zip', mode: 'dark' | 'light'): Promise<ExportJobRecord>;
  updateExportJob(jobId: string, patch: { status: 'queued' | 'running' | 'done' | 'failed'; progress: number; message?: string; fileName?: string; error?: string }): Promise<void>;
  listExportJobs(tokenHash: string, projectId: string): Promise<ExportJobRecord[]>;
  getExportJob(tokenHash: string, projectId: string, jobId: string): Promise<ExportJobRecord | null>;
  failStaleExports(error: string): Promise<number>;
}

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export const newId = (prefix: string) => `${prefix}_${randomBytes(12).toString('base64url')}`;

const shown = (p: ProjectRecord): ShownProject => ({ id: p.id, slug: p.slug, title: p.title, kind: p.kind, themeVersion: p.themeVersion, showLinkEnabled: p.showLinkEnabled });

const CLI_TOUCH_MS = 60_000;
const SESSIONS_KEPT = 20;
const EXPORTS_LISTED = 20;
const EXPORTS_STORED = 100;

const UNSHARED_OWNER = 'the talk must be shared with its new owner';
export const AMBIGUOUS_LOGIN = 'several active accounts use this login, an admin has to disable the stale ones first';

type SessionRow = { tokenHash: string; userId: string; expiresAt: number; createdAt: number };
type CliTokenRow = Omit<CliTokenSummary, 'expired'> & { tokenHash: string; userId: string; revoked: boolean };
type MembershipRow = { id: string; projectId: string; userId: string; role: 'owner' | 'editor' | 'viewer'; status: 'pending' | 'accepted'; invitedBy: string; createdAt: number; acceptedAt?: number };

type PersistedState = {
  users: UserRecord[];
  sessions: SessionRow[];
  cliTokens: CliTokenRow[];
  allowlist: AllowlistRecord[];
  invites: InviteRecord[];
  projects: ProjectRecord[];
  memberships: MembershipRow[];
  exportJobs: ExportJobRecord[];
};

const emptyState = (): PersistedState => ({
  users: [],
  sessions: [],
  cliTokens: [],
  allowlist: [],
  invites: [],
  projects: [],
  memberships: [],
  exportJobs: [],
});

export class FileStore implements AppStore {
  onSave: (() => void) | null = null;
  private file: string | null;
  private state: PersistedState;

  constructor(file: string | null = null) {
    this.file = file;
    this.state = emptyState();
    if (file && existsSync(file)) {
      try {
        const parsed = JSON.parse(readFileSync(file, 'utf8'));
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('its content is not a JSON object');
        this.state = { ...emptyState(), ...parsed };
      } catch (e) {
        throw new Error(`The store ${file} cannot be read, and was left as it was: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  private save(): void {
    this.onSave?.();
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.state, null, 2) + '\n', { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  private activeUser(tokenHash: string): UserRecord {
    const now = Date.now();
    const session = this.state.sessions.find((s) => s.tokenHash === tokenHash && s.expiresAt > now);
    if (session) {
      const user = this.state.users.find((u) => u.id === session.userId);
      if (!user || user.status !== 'active') throw new Error('account disabled');
      return user;
    }
    const cli = this.state.cliTokens.find((t) => t.tokenHash === tokenHash && !t.revoked);
    if (cli) {
      if (cliTokenExpired(cli, now)) throw new Error(CLI_TOKEN_EXPIRED);
      const user = this.state.users.find((u) => u.id === cli.userId);
      if (!user || user.status !== 'active') throw new Error('account disabled');
      return user;
    }
    throw new Error('sign in required');
  }

  private adminUser(tokenHash: string): UserRecord {
    const user = this.activeUser(tokenHash);
    if (user.role !== 'admin') throw new Error('admin permission required');
    return user;
  }

  private sharedWith(projectId: string, userId: string): boolean {
    return this.state.memberships.some((m) => m.projectId === projectId && m.userId === userId && m.status === 'accepted');
  }

  private roleOf(user: UserRecord, projectId: string): Exclude<Role, 'show'> | null {
    const project = this.state.projects.find((p) => p.id === projectId && !p.archived);
    if (!project) return null;
    if (project.ownerId === user.id) return 'owner';
    const m = this.state.memberships.find((x) => x.projectId === projectId && x.userId === user.id && x.status === 'accepted');
    return m ? m.role : null;
  }

  async authenticateOAuth(input: OAuthAuthInput): Promise<{ user: UserRecord }> {
    const login = input.login.trim().toLowerCase();
    const now = Date.now();
    const admin = input.isBootstrapAdmin || (input.isAdminLogin === true && !this.state.users.some((u) => u.role === 'admin'));
    let user = this.state.users.find((u) => u.provider === input.provider && u.externalId === input.externalId);
    if (user) {
      if (user.status !== 'active') throw new Error('account disabled');
      user.login = login;
      user.name = input.name.trim() || user.name;
      if (input.email) user.email = input.email;
      if (input.avatarUrl) user.avatarUrl = input.avatarUrl;
      if (admin) user.role = 'admin';
      if (input.isOrgMember !== undefined) user.isOrgMember = input.isOrgMember;
      user.lastLoginAt = now;
    } else {
      const allowed = this.state.allowlist.some((a) => a.login === login);
      const invite = input.inviteToken
        ? this.state.invites.find((i) => i.token === input.inviteToken && !i.revoked && i.usedCount < i.maxUses && (!i.expiresAt || i.expiresAt > now))
        : undefined;
      if (!admin && !input.isOrgMember && !allowed && !invite) {
        throw new Error(input.inviteToken ? 'this invite link no longer works, ask for a new one' : 'membership in the group organization or an invite is required');
      }
      if (invite) invite.usedCount += 1;
      user = {
        id: newId('usr'),
        provider: input.provider,
        externalId: input.externalId,
        login,
        name: input.name.trim() || login,
        email: input.email,
        avatarUrl: input.avatarUrl,
        role: admin ? 'admin' : 'member',
        status: 'active',
        createdAt: now,
        lastLoginAt: now,
        isOrgMember: input.isOrgMember ?? false,
      };
      this.state.users.push(user);
    }
    const alive = this.state.sessions.filter((s) => s.expiresAt > now);
    const own = new Set(alive.filter((s) => s.userId === user.id).slice(0, 1 - SESSIONS_KEPT));
    this.state.sessions = alive.filter((s) => !own.has(s));
    this.state.sessions.push({ tokenHash: input.sessionTokenHash, userId: user.id, expiresAt: input.sessionExpiresAt, createdAt: now });
    this.save();
    return { user: { ...user } };
  }

  async whoami(tokenHash: string): Promise<UserRecord | null> {
    try {
      return { ...this.activeUser(tokenHash) };
    } catch (e) {
      if ((e as Error).message === CLI_TOKEN_EXPIRED) throw e;
      return null;
    }
  }

  private listedTokens(userId: string): CliTokenRow[] {
    return this.state.cliTokens.filter((t) => t.userId === userId && !t.revoked);
  }

  async touchCliToken(tokenHash: string): Promise<void> {
    const now = Date.now();
    const cli = this.state.cliTokens.find((t) => t.tokenHash === tokenHash && !t.revoked);
    if (!cli || cliTokenExpired(cli, now) || now - (cli.lastUsedAt ?? 0) < CLI_TOUCH_MS) return;
    cli.lastUsedAt = now;
    this.save();
  }

  async signOut(tokenHash: string): Promise<void> {
    this.state.sessions = this.state.sessions.filter((s) => s.tokenHash !== tokenHash);
    this.save();
  }

  async setLogo(tokenHash: string, name: 'lockup' | 'logo', choice: string): Promise<void> {
    const user = this.activeUser(tokenHash);
    user.logos = { ...user.logos, [name]: choice };
    this.save();
  }

  async storageOf(projectOrUserId: string): Promise<AccountStorage | null> {
    const ownerId = this.state.projects.find((p) => p.id === projectOrUserId)?.ownerId ?? this.state.users.find((u) => u.id === projectOrUserId)?.id;
    if (!ownerId) return null;
    const owner = this.state.users.find((u) => u.id === ownerId);
    return { ownerId, ofLab: !owner || isOfLab(owner), limitBytes: owner?.storageLimitBytes, projectIds: this.ownedOnDisk(ownerId).map((p) => p.id) };
  }

  private ownedOnDisk(userId: string): ProjectRecord[] {
    return this.state.projects.filter((p) => p.ownerId === userId && onDisk(p));
  }

  async setStorageLimit(userId: string, limitBytes: number): Promise<void> {
    const user = this.state.users.find((u) => u.id === userId);
    if (!user) throw new Error('user not found');
    user.storageLimitBytes = limitBytes;
    this.save();
  }

  async createCliToken(sessionTokenHash: string, cliTokenHash: string, name: string): Promise<{ id: string }> {
    if (!this.state.sessions.some((s) => s.tokenHash === sessionTokenHash && s.expiresAt > Date.now())) throw new Error('creating a CLI token needs a browser session');
    const user = this.activeUser(sessionTokenHash);
    const now = Date.now();
    const label = newCliTokenName(name, this.listedTokens(user.id), now);
    const id = newId('cli');
    this.state.cliTokens.push({ id, tokenHash: cliTokenHash, userId: user.id, name: label, revoked: false, createdAt: now });
    this.save();
    return { id };
  }

  async listCliTokens(tokenHash: string): Promise<CliTokenSummary[]> {
    const user = this.activeUser(tokenHash);
    const now = Date.now();
    return this.listedTokens(user.id).map(({ id, name, createdAt, lastUsedAt }) => ({
      id,
      name,
      expired: cliTokenExpired({ createdAt, lastUsedAt }, now),
      createdAt,
      lastUsedAt,
    }));
  }

  async revokeCliToken(tokenHash: string, id: string): Promise<void> {
    const user = this.activeUser(tokenHash);
    const item = this.state.cliTokens.find((t) => t.id === id);
    if (!item || (item.userId !== user.id && user.role !== 'admin')) throw new Error('token not found');
    this.state.cliTokens = this.state.cliTokens.filter((t) => t !== item);
    this.save();
  }

  private peopleOf(project: ProjectRecord): TalkPerson[] {
    return [project.ownerId, ...this.state.memberships.filter((m) => m.projectId === project.id && m.status === 'accepted').map((m) => m.userId)].flatMap((id) => {
      const person = this.state.users.find((u) => u.id === id);
      return person ? [{ id, name: person.name, avatarUrl: person.avatarUrl }] : [];
    });
  }

  private deviceUser(): UserRecord | undefined {
    return this.state.users.find((u) => u.provider === 'local' && u.externalId === 'device');
  }

  signInDevice(tokenHash: string, name: string): UserRecord {
    const now = Date.now();
    let user = this.deviceUser();
    if (!user) {
      user = { id: newId('usr'), provider: 'local', externalId: 'device', login: 'device', name, role: 'member', status: 'active', createdAt: now, lastLoginAt: now, isOrgMember: false };
      this.state.users.push(user);
    }
    if (user.account === undefined) user.name = name;
    user.lastLoginAt = now;
    this.state.sessions = [{ tokenHash, userId: user.id, expiresAt: Number.MAX_SAFE_INTEGER, createdAt: now }];
    this.save();
    return { ...user };
  }

  deviceAccount(): number | undefined {
    return this.deviceUser()?.account;
  }

  setDeviceAccount(name: string, account?: DeviceProfile): void {
    const { id, login = 'device', email, avatarUrl } = account ?? {};
    Object.assign(this.deviceUser()!, { account: id, login, name: account?.name ?? name, email, avatarUrl });
    this.save();
  }

  records(): ProjectRecord[] {
    return this.state.projects.map((project) => ({ ...project }));
  }

  addRecord(record: Omit<ProjectRecord, 'ownerId' | 'slug' | 'showLinkEnabled' | 'archived'>): void {
    const slug = `${cleanStem(record.title, 'talk')}-${randomBytes(3).toString('hex')}`;
    this.state.projects.push({ ...record, slug, ownerId: this.deviceUser()!.id, showLinkEnabled: false, archived: record.deletedAt !== undefined });
    this.save();
  }

  changeRecord(projectId: string, change: Partial<Pick<ProjectRecord, 'title' | 'themeVersion' | 'deletedAt'>>): void {
    const project = this.state.projects.find((p) => p.id === projectId)!;
    Object.assign(project, change);
    if ('deletedAt' in change) project.archived = change.deletedAt !== undefined;
    this.save();
  }

  async listDashboard(tokenHash: string): Promise<Dashboard> {
    const user = this.activeUser(tokenHash);
    const byId = new Map<string, ProjectWithRole>();
    for (const p of this.state.projects) {
      if (!p.archived && p.ownerId === user.id) byId.set(p.id, { ...p, role: 'owner' });
    }
    const pendingInvites: PendingInvite[] = [];
    for (const m of this.state.memberships) {
      if (m.userId !== user.id) continue;
      const p = this.state.projects.find((x) => x.id === m.projectId && !x.archived);
      if (!p) continue;
      if (m.status === 'pending') {
        const inviter = this.state.users.find((u) => u.id === m.invitedBy);
        pendingInvites.push({
          projectId: p.id,
          slug: p.slug,
          title: p.title,
          kind: p.kind,
          role: m.role,
          invitedBy: inviter?.name ?? 'Group member',
          inviterAvatarUrl: inviter?.avatarUrl,
          createdAt: m.createdAt,
        });
      } else if (!byId.has(p.id)) {
        byId.set(p.id, { ...p, role: m.role });
      }
    }
    const now = Date.now();
    return {
      projects: [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt).map((p) => ({ ...p, people: this.peopleOf(p) })),
      pendingInvites,
      deleted: this.state.projects
        .filter((p) => p.ownerId === user.id && restorable(p, now))
        .sort((a, b) => b.deletedAt! - a.deletedAt!)
        .map((p) => ({ id: p.id, title: p.title, kind: p.kind, deletedAt: p.deletedAt! })),
    };
  }

  async getAccess(tokenHash: string, projectId: string): Promise<ProjectAccess | null> {
    return this.accessOf(this.activeUser(tokenHash), projectId);
  }

  async getAccessForUser(userId: string, projectId: string): Promise<ProjectAccess | null> {
    const user = this.state.users.find((u) => u.id === userId && u.status === 'active');
    return user ? this.accessOf(user, projectId) : null;
  }

  private accessOf(user: UserRecord, projectId: string): ProjectAccess | null {
    const role = this.roleOf(user, projectId);
    if (!role) return null;
    const project = this.state.projects.find((p) => p.id === projectId && !p.archived);
    return project ? { project: { ...project }, role, user: { ...user } } : null;
  }

  async getByShowToken(showToken: string): Promise<ShownProject | null> {
    const project = this.state.projects.find((p) => !p.archived && p.showLinkEnabled && p.showLinkToken === showToken);
    return project ? shown(project) : null;
  }

  async createProject(
    tokenHash: string,
    input: { slug: string; title: string; kind: ProjectKind; themeVersion: string },
  ): Promise<ProjectRecord> {
    const user = this.activeUser(tokenHash);
    if (user.externalId !== 'device' && this.ownedOnDisk(user.id).length >= MAX_TALKS) throw new Error(STORAGE_FULL);
    const now = Date.now();
    const project: ProjectRecord = {
      id: newId('prj'),
      slug: capped(input.slug, MAX_TITLE, 'the slug'),
      title: capped(input.title.trim() || 'Your Title', MAX_TITLE, 'the title'),
      kind: input.kind,
      ownerId: user.id,
      themeVersion: capped(input.themeVersion, MAX_NAME, 'the theme version'),
      showLinkEnabled: false,
      archived: false,
      createdAt: now,
      updatedAt: now,
    };
    this.state.projects.push(project);
    this.save();
    return { ...project };
  }

  async updateProject(
    tokenHash: string,
    projectId: string,
    patch: { title?: string },
  ): Promise<ProjectRecord> {
    const user = this.activeUser(tokenHash);
    const role = this.roleOf(user, projectId);
    if (role !== 'owner' && role !== 'editor') throw new Error('editor permission required');
    const project = this.state.projects.find((p) => p.id === projectId && !p.archived);
    if (!project) throw new Error('project not found');
    const title = patch.title === undefined ? undefined : capped(patch.title.trim() || 'Your Title', MAX_TITLE, 'the title');
    const before = { ...project };
    if (title !== undefined) project.title = title;
    project.updatedAt = Date.now();
    try {
      this.save();
    } catch (e) {
      Object.assign(project, before);
      throw e;
    }
    return { ...project };
  }

  async setGitBinding(projectId: string, binding: GitBinding): Promise<void> {
    const project = this.state.projects.find((p) => p.id === projectId && !p.archived);
    if (!project) throw new Error('project not found');
    if (!(Number.isFinite(binding.minutes) && binding.minutes >= 0)) throw new Error('autoBackupMinutes must be a number of minutes');
    project.githubRepo = binding.repo || undefined;
    project.githubBranch = binding.branch || undefined;
    project.autoBackupMinutes = binding.repo ? Math.floor(binding.minutes) : 0;
    project.updatedAt = Date.now();
    this.save();
  }

  async setThemeVersion(projectId: string, themeVersion: string): Promise<string | null> {
    const project = this.state.projects.find((p) => p.id === projectId && (!p.archived || p.deletedAt !== undefined));
    if (!project || project.themeVersion === themeVersion) return null;
    const previous = project.themeVersion;
    project.themeVersion = themeVersion;
    this.save();
    return previous;
  }

  async touchProject(projectId: string): Promise<void> {
    const project = this.state.projects.find((p) => p.id === projectId && !p.archived);
    if (!project) return;
    project.updatedAt = Date.now();
    this.save();
  }

  private scheduleOf(p: ProjectRecord): ScheduledBackup | null {
    if (p.archived || !p.githubRepo || !(p.autoBackupMinutes && p.autoBackupMinutes > 0)) return null;
    const ids = [p.ownerId, ...this.state.memberships.filter((m) => m.projectId === p.id && m.status === 'accepted').map((m) => m.userId)];
    const members = ids
      .map((id) => this.state.users.find((u) => u.id === id))
      .filter((u): u is UserRecord => !!u)
      .map((u) => ({ userId: u.id, login: u.login, name: u.name }));
    const owner = this.state.users.find((u) => u.id === p.ownerId && u.status === 'active');
    return {
      projectId: p.id,
      slug: p.slug,
      themeVersion: p.themeVersion,
      repo: p.githubRepo,
      branch: p.githubBranch || 'main',
      minutes: p.autoBackupMinutes,
      members,
      owner: owner ? { login: owner.login, role: owner.role } : null,
    };
  }

  async listScheduledBackups(): Promise<ScheduledBackup[]> {
    return this.state.projects.map((p) => this.scheduleOf(p)).filter((s): s is ScheduledBackup => s !== null);
  }

  async scheduledBackup(projectId: string): Promise<ScheduledBackup | null> {
    const p = this.state.projects.find((x) => x.id === projectId);
    return p ? this.scheduleOf(p) : null;
  }

  async deleteProject(tokenHash: string, projectId: string): Promise<void> {
    const user = this.activeUser(tokenHash);
    const role = this.roleOf(user, projectId);
    if (role !== 'owner') throw new Error('owner permission required');
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project) throw new Error('project not found');
    project.archived = true;
    project.deletedAt = Date.now();
    this.save();
  }

  async restoreProject(tokenHash: string, projectId: string): Promise<void> {
    const user = this.activeUser(tokenHash);
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project || project.ownerId !== user.id || !restorable(project, Date.now())) throw new Error('project not found');
    project.archived = false;
    delete project.deletedAt;
    this.save();
  }

  async listExpiredProjects(): Promise<string[]> {
    const now = Date.now();
    return this.state.projects.filter((p) => expired(p, now)).map((p) => p.id);
  }

  async forgetProject(projectId: string): Promise<void> {
    const project = this.state.projects.find((p) => p.id === projectId);
    if (!project || !expired(project, Date.now())) return;
    delete project.deletedAt;
    this.save();
  }

  async rollbackProjectCreation(projectId: string): Promise<void> {
    this.state.projects = this.state.projects.filter((p) => p.id !== projectId);
    this.state.memberships = this.state.memberships.filter((m) => m.projectId !== projectId);
    this.save();
  }

  async shareProject(tokenHash: string, projectId: string, targetLogin: string, role: 'editor' | 'viewer'): Promise<{ status: string; targetUserId: string }> {
    const user = this.activeUser(tokenHash);
    const callerRole = this.roleOf(user, projectId);
    if (callerRole !== 'owner') throw new Error('owner permission required');
    const matches = this.state.users.filter((u) => u.login === targetLogin.trim().toLowerCase() && u.status === 'active');
    if (matches.length > 1) throw new Error(AMBIGUOUS_LOGIN);
    const target = matches[0];
    if (!target) throw new Error('member not found');
    const project = this.state.projects.find((p) => p.id === projectId && !p.archived);
    if (!project || project.ownerId === target.id) throw new Error('user is already owner');
    const existing = this.state.memberships.find((m) => m.projectId === projectId && m.userId === target.id);
    if (existing) {
      existing.role = role;
      this.save();
      return { status: existing.status, targetUserId: target.id };
    }
    const owned = new Set(this.ownedOnDisk(user.id).map((p) => p.id));
    if (this.state.memberships.filter((m) => m.status === 'pending' && owned.has(m.projectId)).length >= MAX_OPEN_INVITES) throw new Error('access denied');
    this.state.memberships.push({
      id: newId('mem'),
      projectId,
      userId: target.id,
      role,
      status: 'pending',
      invitedBy: user.id,
      createdAt: Date.now(),
    });
    this.save();
    return { status: 'pending', targetUserId: target.id };
  }

  async respondInvite(tokenHash: string, projectId: string, action: 'accept' | 'decline'): Promise<{ status: 'accepted' | 'declined' }> {
    const user = this.activeUser(tokenHash);
    const index = this.state.memberships.findIndex((m) => m.projectId === projectId && m.userId === user.id && m.status === 'pending');
    if (index < 0) throw new Error('pending invite not found');
    if (action === 'decline') {
      this.state.memberships.splice(index, 1);
      this.save();
      return { status: 'declined' };
    }
    this.state.memberships[index].status = 'accepted';
    this.state.memberships[index].acceptedAt = Date.now();
    this.save();
    return { status: 'accepted' };
  }

  async revokeMember(tokenHash: string, projectId: string, targetUserId: string): Promise<{ revokedBy: string }> {
    const user = this.activeUser(tokenHash);
    const callerRole = this.roleOf(user, projectId);
    if (callerRole !== 'owner') throw new Error('owner permission required');
    this.state.memberships = this.state.memberships.filter((m) => !(m.projectId === projectId && m.userId === targetUserId));
    this.save();
    return { revokedBy: user.name };
  }

  async listMembers(tokenHash: string, projectId: string): Promise<MemberSummary[]> {
    const user = this.activeUser(tokenHash);
    if (!this.roleOf(user, projectId)) throw new Error('access denied');
    const project = this.state.projects.find((p) => p.id === projectId && !p.archived);
    if (!project) return [];
    const out: MemberSummary[] = [];
    const owner = this.state.users.find((u) => u.id === project.ownerId);
    if (owner) out.push({ userId: owner.id, login: owner.login, name: owner.name, avatarUrl: owner.avatarUrl, role: 'owner', status: 'accepted' });
    for (const m of this.state.memberships) {
      if (m.projectId !== projectId) continue;
      const member = this.state.users.find((u) => u.id === m.userId);
      if (member) out.push({ userId: member.id, login: member.login, name: member.name, avatarUrl: member.avatarUrl, role: m.role, status: m.status });
    }
    return out;
  }

  async setShowLink(tokenHash: string, projectId: string, enabled: boolean, token?: string): Promise<{ showLinkEnabled: boolean; showLinkToken: string | null }> {
    const user = this.activeUser(tokenHash);
    const callerRole = this.roleOf(user, projectId);
    if (callerRole !== 'owner') throw new Error('owner permission required');
    const project = this.state.projects.find((p) => p.id === projectId && !p.archived);
    if (!project) throw new Error('project not found');
    project.showLinkEnabled = enabled;
    if (token) project.showLinkToken = token;
    project.updatedAt = Date.now();
    this.save();
    return { showLinkEnabled: project.showLinkEnabled, showLinkToken: project.showLinkToken ?? null };
  }

  async listUsers(tokenHash: string): Promise<UserRecord[]> {
    this.adminUser(tokenHash);
    return this.state.users.map((u) => ({ ...u }));
  }

  async listAllProjects(tokenHash: string): Promise<ListedProject[]> {
    this.adminUser(tokenHash);
    return this.state.projects
      .filter((p) => !p.archived)
      .map(({ id, title, kind, ownerId, themeVersion, createdAt, updatedAt }) => {
        const owner = this.state.users.find((u) => u.id === ownerId);
        const sharedWith = this.state.users
          .filter((u) => u.status === 'active' && this.sharedWith(id, u.id))
          .map((u) => ({ id: u.id, name: u.name, login: u.login }));
        return { id, title, kind, ownerId, themeVersion, createdAt, updatedAt, ownerName: owner?.name ?? 'Unknown', ownerLogin: owner?.login ?? '', sharedWith };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async setUserStatus(tokenHash: string, targetUserId: string, status: 'active' | 'disabled'): Promise<{ by: string }> {
    const admin = this.adminUser(tokenHash);
    if (admin.id === targetUserId && status === 'disabled') throw new Error('cannot disable yourself');
    const target = this.state.users.find((u) => u.id === targetUserId);
    if (!target) throw new Error('user not found');
    target.status = status;
    if (status === 'disabled') {
      this.state.sessions = this.state.sessions.filter((s) => s.userId !== targetUserId);
      for (const t of this.state.cliTokens) if (t.userId === targetUserId) t.revoked = true;
    }
    this.save();
    return { by: admin.name };
  }

  async reassignProjectOwner(tokenHash: string, projectId: string, newOwnerId: string): Promise<void> {
    this.adminUser(tokenHash);
    const target = this.state.users.find((u) => u.id === newOwnerId && u.status === 'active');
    if (!target) throw new Error('new owner must be active');
    const project = this.state.projects.find((p) => p.id === projectId && !p.archived);
    if (!project) throw new Error('project not found');
    if (!this.sharedWith(projectId, newOwnerId)) throw new Error(UNSHARED_OWNER);
    this.state.memberships = this.state.memberships.filter((m) => !(m.projectId === projectId && m.userId === newOwnerId));
    project.ownerId = newOwnerId;
    project.updatedAt = Date.now();
    this.save();
  }

  async listAllowlist(tokenHash: string): Promise<AllowlistRecord[]> {
    this.adminUser(tokenHash);
    return this.state.allowlist.map((a) => ({ ...a }));
  }

  async addAllowlist(tokenHash: string, login: string, note?: string): Promise<{ id: string }> {
    const admin = this.adminUser(tokenHash);
    const clean = capped(login.trim().toLowerCase(), MAX_NAME, 'the login');
    if (note !== undefined) capped(note, MAX_NOTE, 'the note');
    const existing = this.state.allowlist.find((a) => a.login === clean);
    if (existing) return { id: existing.id };
    const id = newId('alw');
    this.state.allowlist.push({ id, login: clean, addedBy: admin.id, note, createdAt: Date.now() });
    this.save();
    return { id };
  }

  async removeAllowlist(tokenHash: string, id: string): Promise<void> {
    this.adminUser(tokenHash);
    this.state.allowlist = this.state.allowlist.filter((a) => a.id !== id);
    this.save();
  }

  async listInvites(tokenHash: string): Promise<InviteRecord[]> {
    this.adminUser(tokenHash);
    return this.state.invites.map((i) => ({ ...i }));
  }

  async createInvite(tokenHash: string, token: string, maxUses: number, expiresAt?: number): Promise<{ id: string; token: string }> {
    const admin = this.adminUser(tokenHash);
    const id = newId('inv');
    this.state.invites.push({ id, token, createdBy: admin.id, maxUses: Math.max(1, maxUses), usedCount: 0, expiresAt, revoked: false, createdAt: Date.now() });
    this.save();
    return { id, token };
  }

  async revokeInvite(tokenHash: string, id: string): Promise<void> {
    this.adminUser(tokenHash);
    const invite = this.state.invites.find((i) => i.id === id);
    if (invite) invite.revoked = true;
    this.save();
  }

  async enqueueExport(tokenHash: string, projectId: string, format: 'pdf' | 'pptx' | 'single' | 'zip', mode: 'dark' | 'light'): Promise<ExportJobRecord> {
    const user = this.activeUser(tokenHash);
    if (!this.roleOf(user, projectId)) throw new Error('access denied');
    const now = Date.now();
    const ended = this.state.exportJobs.filter((j) => j.projectId === projectId && (j.status === 'done' || j.status === 'failed'));
    const old = new Set(ended.slice(0, 1 - EXPORTS_STORED));
    this.state.exportJobs = this.state.exportJobs.filter((j) => !old.has(j));
    const job: ExportJobRecord = { id: newId('exp'), projectId, userId: user.id, format, mode, status: 'queued', progress: 0, createdAt: now, updatedAt: now };
    this.state.exportJobs.push(job);
    this.save();
    return { ...job };
  }

  async updateExportJob(
    jobId: string,
    patch: { status: 'queued' | 'running' | 'done' | 'failed'; progress: number; message?: string; fileName?: string; error?: string },
  ): Promise<void> {
    const job = this.state.exportJobs.find((j) => j.id === jobId);
    if (!job) return;
    Object.assign(job, patch, { updatedAt: Date.now() });
    this.save();
  }

  async listExportJobs(tokenHash: string, projectId: string): Promise<ExportJobRecord[]> {
    const user = this.activeUser(tokenHash);
    if (!this.roleOf(user, projectId)) throw new Error('access denied');
    return this.state.exportJobs
      .filter((j) => j.projectId === projectId)
      .reverse()
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, EXPORTS_LISTED)
      .map((j) => ({ ...j }));
  }

  async getExportJob(tokenHash: string, projectId: string, jobId: string): Promise<ExportJobRecord | null> {
    const user = this.activeUser(tokenHash);
    if (!this.roleOf(user, projectId)) throw new Error('access denied');
    const job = this.state.exportJobs.find((j) => j.id === jobId && j.projectId === projectId);
    return job ? { ...job } : null;
  }

  async failStaleExports(error: string): Promise<number> {
    const stale = this.state.exportJobs.filter((j) => j.status === 'queued' || j.status === 'running');
    const now = Date.now();
    for (const job of stale) Object.assign(job, { status: 'failed', progress: 0, error, updatedAt: now });
    if (stale.length) this.save();
    return stale.length;
  }
}
