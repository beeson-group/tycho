import { v } from 'convex/values';
import { capped, MAX_NAME, MAX_NOTE, mutation, query, requireAdmin } from './lib.ts';

export const listUsers = query({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx.db, args.tokenHash);
    const users = await ctx.db.query('users').collect();
    return users.map((u) => ({ ...u, id: u._id }));
  },
});

export const listAllProjects = query({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx.db, args.tokenHash);
    const projects = await ctx.db.query('projects').collect();
    const out = [];
    for (const p of projects) {
      if (p.archived) continue;
      const owner = await ctx.db.get(p.ownerId);
      const shares = await ctx.db
        .query('memberships')
        .withIndex('by_project', (q) => q.eq('projectId', p._id))
        .collect();
      const sharedWith = [];
      for (const m of shares) {
        const member = m.status === 'accepted' ? await ctx.db.get(m.userId) : null;
        if (member?.status === 'active') sharedWith.push({ id: member._id, name: member.name, login: member.login });
      }
      out.push({ id: p._id, title: p.title, kind: p.kind, ownerId: p.ownerId, themeVersion: p.themeVersion, createdAt: p.createdAt, updatedAt: p.updatedAt, ownerName: owner?.name ?? 'Unknown', ownerLogin: owner?.login ?? '', sharedWith });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  },
});

export const setUserStatus = mutation({
  args: {
    tokenHash: v.string(),
    targetUserId: v.id('users'),
    status: v.union(v.literal('active'), v.literal('disabled')),
  },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx.db, args.tokenHash);
    if (admin._id === args.targetUserId && args.status === 'disabled') throw new Error('cannot disable yourself');
    await ctx.db.patch(args.targetUserId, { status: args.status });
    if (args.status === 'disabled') {
      const sessions = await ctx.db
        .query('sessions')
        .withIndex('by_user', (q) => q.eq('userId', args.targetUserId))
        .collect();
      for (const s of sessions) await ctx.db.delete(s._id);
      const tokens = await ctx.db
        .query('cliTokens')
        .withIndex('by_user', (q) => q.eq('userId', args.targetUserId))
        .collect();
      for (const t of tokens) await ctx.db.patch(t._id, { revoked: true });
    }
    return { ok: true, by: admin.name };
  },
});

export const reassignProjectOwner = mutation({
  args: {
    tokenHash: v.string(),
    projectId: v.id('projects'),
    newOwnerId: v.id('users'),
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx.db, args.tokenHash);
    const target = await ctx.db.get(args.newOwnerId);
    if (!target || target.status !== 'active') throw new Error('new owner must be active');
    const project = await ctx.db.get(args.projectId);
    if (!project || project.archived) throw new Error('project not found');
    const existing = await ctx.db
      .query('memberships')
      .withIndex('by_project_user', (q) => q.eq('projectId', args.projectId).eq('userId', args.newOwnerId))
      .first();
    if (existing?.status !== 'accepted') throw new Error('the talk must be shared with its new owner');
    await ctx.db.delete(existing._id);
    await ctx.db.patch(args.projectId, { ownerId: args.newOwnerId, updatedAt: Date.now() });
    return { ok: true };
  },
});

export const listAllowlist = query({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx.db, args.tokenHash);
    const rows = await ctx.db.query('allowlist').collect();
    return rows.map((r) => ({ ...r, id: r._id }));
  },
});

export const addAllowlist = mutation({
  args: { tokenHash: v.string(), login: v.string(), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx.db, args.tokenHash);
    const login = capped(args.login.trim().toLowerCase(), MAX_NAME, 'the login');
    if (args.note !== undefined) capped(args.note, MAX_NOTE, 'the note');
    const existing = await ctx.db
      .query('allowlist')
      .withIndex('by_login', (q) => q.eq('login', login))
      .first();
    if (existing) return { id: existing._id };
    const id = await ctx.db.insert('allowlist', { login, addedBy: admin._id, note: args.note, createdAt: Date.now() });
    return { id };
  },
});

export const removeAllowlist = mutation({
  args: { tokenHash: v.string(), id: v.id('allowlist') },
  handler: async (ctx, args) => {
    await requireAdmin(ctx.db, args.tokenHash);
    await ctx.db.delete(args.id);
    return { ok: true };
  },
});

export const listInvites = query({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx.db, args.tokenHash);
    const rows = await ctx.db.query('invites').collect();
    return rows.map((r) => ({ ...r, id: r._id }));
  },
});

export const createInvite = mutation({
  args: { tokenHash: v.string(), token: v.string(), maxUses: v.number(), expiresAt: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const admin = await requireAdmin(ctx.db, args.tokenHash);
    const id = await ctx.db.insert('invites', {
      token: args.token,
      createdBy: admin._id,
      maxUses: Math.max(1, args.maxUses),
      usedCount: 0,
      expiresAt: args.expiresAt,
      revoked: false,
      createdAt: Date.now(),
    });
    return { id, token: args.token };
  },
});

export const revokeInvite = mutation({
  args: { tokenHash: v.string(), id: v.string() },
  handler: async (ctx, args) => {
    await requireAdmin(ctx.db, args.tokenHash);
    const id = ctx.db.normalizeId('invites', args.id);
    if (id && (await ctx.db.get(id))) await ctx.db.patch(id, { revoked: true });
    return { ok: true };
  },
});
