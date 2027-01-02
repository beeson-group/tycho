import { v, type GenericId } from 'convex/values';
import type { DocumentByName } from 'convex/server';
import {
  assertInternal,
  canEditProject,
  canManageProject,
  capped,
  effectiveRole,
  expired,
  MAX_NAME,
  MAX_OPEN_INVITES,
  MAX_TALKS,
  MAX_TITLE,
  mutation,
  onDisk,
  query,
  requireActiveUser,
  restorable,
  STORAGE_FULL,
  type DataModel,
  type DbReader,
} from './lib.ts';

async function ownedOnDisk(db: DbReader, ownerId: GenericId<'users'>) {
  const owned = await db
    .query('projects')
    .withIndex('by_owner', (q) => q.eq('ownerId', ownerId))
    .collect();
  return owned.filter(onDisk);
}

async function peopleOf(db: DbReader, project: DocumentByName<DataModel, 'projects'>) {
  const memberships = await db
    .query('memberships')
    .withIndex('by_project', (q) => q.eq('projectId', project._id))
    .collect();
  const people = [];
  for (const id of [project.ownerId, ...memberships.filter((m) => m.status === 'accepted').map((m) => m.userId)]) {
    const person = await db.get(id);
    if (person) people.push({ id: person._id, name: person.name, avatarUrl: person.avatarUrl });
  }
  return people;
}

export const listDashboard = query({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const memberships = await ctx.db
      .query('memberships')
      .withIndex('by_user', (q) => q.eq('userId', user._id))
      .collect();
    const owned = await ctx.db
      .query('projects')
      .withIndex('by_owner', (q) => q.eq('ownerId', user._id))
      .collect();
    const byId = new Map<string, { project: (typeof owned)[number]; role: 'owner' | 'editor' | 'viewer' }>();
    for (const project of owned) {
      if (!project.archived) byId.set(project._id, { project, role: 'owner' });
    }
    const pendingInvites = [];
    for (const m of memberships) {
      const project = await ctx.db.get(m.projectId);
      if (!project || project.archived) continue;
      if (m.status === 'pending') {
        const inviter = await ctx.db.get(m.invitedBy);
        pendingInvites.push({
          projectId: project._id,
          slug: project.slug,
          title: project.title,
          kind: project.kind,
          role: m.role,
          invitedBy: inviter?.name ?? 'Group member',
          inviterAvatarUrl: inviter?.avatarUrl,
          createdAt: m.createdAt,
        });
      } else if (!byId.has(project._id)) {
        byId.set(project._id, { project, role: m.role });
      }
    }
    const projects = [];
    for (const { project, role } of [...byId.values()].sort((a, b) => b.project.updatedAt - a.project.updatedAt)) {
      projects.push({ ...project, id: project._id, role, people: await peopleOf(ctx.db, project) });
    }
    const now = Date.now();
    const deleted = owned
      .filter((p) => restorable(p, now))
      .sort((a, b) => b.deletedAt! - a.deletedAt!)
      .map((p) => ({ id: p._id, title: p.title, kind: p.kind, deletedAt: p.deletedAt! }));
    return { projects, pendingInvites, deleted };
  },
});

export const getAccess = query({
  args: { tokenHash: v.string(), projectId: v.id('projects') },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const role = await effectiveRole(ctx.db, user, args.projectId);
    if (!role) return null;
    const project = await ctx.db.get(args.projectId);
    return project ? { project: { ...project, id: project._id }, role, user } : null;
  },
});

export const getAccessForUser = query({
  args: { secret: v.string(), userId: v.id('users'), projectId: v.id('projects') },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    const user = await ctx.db.get(args.userId);
    if (!user || user.status !== 'active') return null;
    const role = await effectiveRole(ctx.db, user, args.projectId);
    if (!role) return null;
    const project = await ctx.db.get(args.projectId);
    return project ? { project: { ...project, id: project._id }, role, user } : null;
  },
});

export const getByShowToken = query({
  args: { showToken: v.string() },
  handler: async (ctx, args) => {
    const project = await ctx.db
      .query('projects')
      .withIndex('by_show_token', (q) => q.eq('showLinkToken', args.showToken))
      .first();
    if (!project || project.archived || !project.showLinkEnabled) return null;
    return { id: project._id, slug: project.slug, title: project.title, kind: project.kind, themeVersion: project.themeVersion, showLinkEnabled: project.showLinkEnabled };
  },
});

export const createProject = mutation({
  args: {
    tokenHash: v.string(),
    slug: v.string(),
    title: v.string(),
    kind: v.union(v.literal('talk'), v.literal('poster')),
    themeVersion: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    if ((await ownedOnDisk(ctx.db, user._id)).length >= MAX_TALKS) throw new Error(STORAGE_FULL);
    const now = Date.now();
    const id = await ctx.db.insert('projects', {
      slug: capped(args.slug, MAX_TITLE, 'the slug'),
      title: capped(args.title.trim() || 'Your Title', MAX_TITLE, 'the title'),
      kind: args.kind,
      ownerId: user._id,
      themeVersion: capped(args.themeVersion, MAX_NAME, 'the theme version'),
      showLinkEnabled: false,
      archived: false,
      createdAt: now,
      updatedAt: now,
    });
    const project = await ctx.db.get(id);
    return project ? { ...project, id } : null;
  },
});

export const updateProject = mutation({
  args: {
    tokenHash: v.string(),
    projectId: v.id('projects'),
    title: v.optional(v.string()),
    themeVersion: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const role = await effectiveRole(ctx.db, user, args.projectId);
    if (!canEditProject(role)) throw new Error('editor permission required');
    const patch: Record<string, unknown> = { updatedAt: Date.now() };
    if (args.title !== undefined) patch.title = capped(args.title.trim() || 'Your Title', MAX_TITLE, 'the title');
    if (args.themeVersion !== undefined) patch.themeVersion = capped(args.themeVersion, MAX_NAME, 'the theme version');
    await ctx.db.patch(args.projectId, patch);
    const updated = await ctx.db.get(args.projectId);
    return updated ? { ...updated, id: updated._id } : null;
  },
});

export const deleteProject = mutation({
  args: { tokenHash: v.string(), projectId: v.id('projects'), restorable: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const role = await effectiveRole(ctx.db, user, args.projectId);
    if (!canManageProject(role)) throw new Error('owner permission required');
    await ctx.db.patch(args.projectId, { archived: true, ...(args.restorable ? { deletedAt: Date.now() } : { showLinkEnabled: false }) });
    return { ok: true };
  },
});

export const restoreProject = mutation({
  args: { tokenHash: v.string(), projectId: v.id('projects') },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const project = await ctx.db.get(args.projectId);
    if (!project || project.ownerId !== user._id || !restorable(project, Date.now())) throw new Error('project not found');
    await ctx.db.patch(args.projectId, { archived: false, deletedAt: undefined });
    return { ok: true };
  },
});

export const expireProject = mutation({
  args: { tokenHash: v.string(), projectId: v.id('projects') },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const project = await ctx.db.get(args.projectId);
    if (!project || project.ownerId !== user._id || !restorable(project, Date.now())) throw new Error('project not found');
    await ctx.db.patch(args.projectId, { deletedAt: 0 });
    return { ok: true };
  },
});

export const listExpiredProjects = query({
  args: { secret: v.string() },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    const now = Date.now();
    return (await ctx.db.query('projects').collect()).filter((p) => expired(p, now)).map((p) => p._id);
  },
});

export const forgetProject = mutation({
  args: { secret: v.string(), projectId: v.id('projects') },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    const project = await ctx.db.get(args.projectId);
    if (project && expired(project, Date.now())) await ctx.db.patch(args.projectId, { deletedAt: undefined });
    return { ok: true };
  },
});

export const setGitBinding = mutation({
  args: { secret: v.string(), projectId: v.id('projects'), repo: v.string(), branch: v.string(), minutes: v.number() },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    const project = await ctx.db.get(args.projectId);
    if (!project || project.archived) throw new Error('project not found');
    if (!(Number.isFinite(args.minutes) && args.minutes >= 0)) throw new Error('autoBackupMinutes must be a number of minutes');
    await ctx.db.patch(args.projectId, {
      githubRepo: args.repo || undefined,
      githubBranch: args.branch || undefined,
      autoBackupMinutes: args.repo ? Math.floor(args.minutes) : 0,
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});

export const storageOf = query({
  args: { secret: v.string(), projectOrUserId: v.string() },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    const projectId = ctx.db.normalizeId('projects', args.projectOrUserId);
    const ownerId = projectId ? (await ctx.db.get(projectId))?.ownerId : ctx.db.normalizeId('users', args.projectOrUserId);
    if (!ownerId) return null;
    const owner = await ctx.db.get(ownerId);
    const ofLab = owner?.role === 'admin' || owner?.isOrgMember !== false;
    return { ownerId, ofLab, limitBytes: owner?.storageLimitBytes, projectIds: (await ownedOnDisk(ctx.db, ownerId)).map((p) => p._id) };
  },
});

export const setStorageLimit = mutation({
  args: { secret: v.string(), userId: v.id('users'), limitBytes: v.number() },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    if (!(await ctx.db.get(args.userId))) throw new Error('user not found');
    await ctx.db.patch(args.userId, { storageLimitBytes: args.limitBytes });
    return { ok: true };
  },
});

export const setThemeVersion = mutation({
  args: { secret: v.string(), projectId: v.id('projects'), themeVersion: v.string() },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    const project = await ctx.db.get(args.projectId);
    if (!project || (project.archived && project.deletedAt === undefined) || project.themeVersion === args.themeVersion) return null;
    await ctx.db.patch(args.projectId, { themeVersion: capped(args.themeVersion, MAX_NAME, 'the theme version') });
    return project.themeVersion;
  },
});

export const touchProject = mutation({
  args: { secret: v.string(), projectId: v.id('projects') },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    const project = await ctx.db.get(args.projectId);
    if (project && !project.archived) await ctx.db.patch(args.projectId, { updatedAt: Date.now() });
    return { ok: true };
  },
});

async function scheduleOf(db: DbReader, p: DocumentByName<DataModel, 'projects'>) {
  if (p.archived || !p.githubRepo || !(p.autoBackupMinutes && p.autoBackupMinutes > 0)) return null;
  const memberships = await db
    .query('memberships')
    .withIndex('by_project', (q) => q.eq('projectId', p._id))
    .collect();
  const ids = [p.ownerId, ...memberships.filter((m) => m.status === 'accepted').map((m) => m.userId)];
  const members = [];
  let owner: { login: string; role: string } | null = null;
  for (const id of ids) {
    const u = await db.get(id);
    if (u) members.push({ userId: String(u._id), login: u.login, name: u.name });
    if (u && id === p.ownerId && u.status === 'active') owner = { login: u.login, role: u.role };
  }
  return {
    projectId: String(p._id),
    slug: p.slug,
    themeVersion: p.themeVersion,
    repo: p.githubRepo,
    branch: p.githubBranch || 'main',
    minutes: p.autoBackupMinutes,
    members,
    owner,
  };
}

export const listScheduledBackups = query({
  args: { secret: v.string() },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    const out = [];
    for (const p of await ctx.db.query('projects').collect()) {
      const schedule = await scheduleOf(ctx.db, p);
      if (schedule) out.push(schedule);
    }
    return out;
  },
});

export const scheduledBackup = query({
  args: { secret: v.string(), projectId: v.string() },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    const id = ctx.db.normalizeId('projects', args.projectId);
    const p = id ? await ctx.db.get(id) : null;
    return p ? scheduleOf(ctx.db, p) : null;
  },
});

export const rollbackProjectCreation = mutation({
  args: { secret: v.string(), projectId: v.id('projects') },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    const memberships = await ctx.db
      .query('memberships')
      .withIndex('by_project', (q) => q.eq('projectId', args.projectId))
      .collect();
    for (const m of memberships) await ctx.db.delete(m._id);
    if (await ctx.db.get(args.projectId)) await ctx.db.delete(args.projectId);
    return { ok: true };
  },
});

export const shareProject = mutation({
  args: {
    tokenHash: v.string(),
    projectId: v.id('projects'),
    targetLogin: v.string(),
    role: v.union(v.literal('editor'), v.literal('viewer')),
  },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const callerRole = await effectiveRole(ctx.db, user, args.projectId);
    if (!canManageProject(callerRole)) throw new Error('owner permission required');
    const matches = (
      await ctx.db
        .query('users')
        .withIndex('by_login', (q) => q.eq('login', args.targetLogin.trim().toLowerCase()))
        .collect()
    ).filter((u) => u.status === 'active');
    if (matches.length > 1) throw new Error('several active accounts use this login, an admin has to disable the stale ones first');
    const target = matches[0];
    if (!target) throw new Error('member not found');
    const project = await ctx.db.get(args.projectId);
    if (!project || project.ownerId === target._id) throw new Error('user is already owner');
    const existing = await ctx.db
      .query('memberships')
      .withIndex('by_project_user', (q) => q.eq('projectId', args.projectId).eq('userId', target._id))
      .first();
    if (existing) {
      await ctx.db.patch(existing._id, { role: args.role });
      return { status: existing.status, targetUserId: target._id };
    }
    let open = 0;
    for (const { _id } of await ownedOnDisk(ctx.db, user._id)) {
      const shares = await ctx.db
        .query('memberships')
        .withIndex('by_project', (q) => q.eq('projectId', _id))
        .collect();
      open += shares.filter((m) => m.status === 'pending').length;
    }
    if (open >= MAX_OPEN_INVITES) throw new Error('access denied');
    await ctx.db.insert('memberships', {
      projectId: args.projectId,
      userId: target._id,
      role: args.role,
      status: 'pending',
      invitedBy: user._id,
      createdAt: Date.now(),
    });
    return { status: 'pending', targetUserId: target._id };
  },
});

export const respondInvite = mutation({
  args: {
    tokenHash: v.string(),
    projectId: v.id('projects'),
    action: v.union(v.literal('accept'), v.literal('decline')),
  },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const membership = await ctx.db
      .query('memberships')
      .withIndex('by_project_user', (q) => q.eq('projectId', args.projectId).eq('userId', user._id))
      .first();
    if (!membership || membership.status !== 'pending') throw new Error('pending invite not found');
    if (args.action === 'decline') {
      await ctx.db.delete(membership._id);
      return { status: 'declined' };
    }
    await ctx.db.patch(membership._id, { status: 'accepted', acceptedAt: Date.now() });
    return { status: 'accepted' };
  },
});

export const revokeMember = mutation({
  args: { tokenHash: v.string(), projectId: v.id('projects'), targetUserId: v.id('users') },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const callerRole = await effectiveRole(ctx.db, user, args.projectId);
    if (!canManageProject(callerRole)) throw new Error('owner permission required');
    const membership = await ctx.db
      .query('memberships')
      .withIndex('by_project_user', (q) => q.eq('projectId', args.projectId).eq('userId', args.targetUserId))
      .first();
    if (membership) await ctx.db.delete(membership._id);
    return { ok: true, revokedBy: user.name };
  },
});

export const listMembers = query({
  args: { tokenHash: v.string(), projectId: v.id('projects') },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const role = await effectiveRole(ctx.db, user, args.projectId);
    if (!role) throw new Error('access denied');
    const project = await ctx.db.get(args.projectId);
    if (!project) return [];
    const owner = await ctx.db.get(project.ownerId);
    const list = owner
      ? [{ userId: owner._id, login: owner.login, name: owner.name, avatarUrl: owner.avatarUrl, role: 'owner', status: 'accepted' }]
      : [];
    const memberships = await ctx.db
      .query('memberships')
      .withIndex('by_project', (q) => q.eq('projectId', args.projectId))
      .collect();
    for (const m of memberships) {
      const member = await ctx.db.get(m.userId);
      if (!member) continue;
      list.push({ userId: member._id, login: member.login, name: member.name, avatarUrl: member.avatarUrl, role: m.role, status: m.status });
    }
    return list;
  },
});

export const setShowLink = mutation({
  args: {
    tokenHash: v.string(),
    projectId: v.id('projects'),
    enabled: v.boolean(),
    token: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const role = await effectiveRole(ctx.db, user, args.projectId);
    if (!canManageProject(role)) throw new Error('owner permission required');
    const project = await ctx.db.get(args.projectId);
    if (!project) throw new Error('project not found');
    const nextToken = args.token ?? project.showLinkToken;
    await ctx.db.patch(args.projectId, {
      showLinkEnabled: args.enabled,
      ...(nextToken ? { showLinkToken: nextToken } : {}),
      updatedAt: Date.now(),
    });
    return { showLinkEnabled: args.enabled, showLinkToken: nextToken ?? null };
  },
});
