import { v } from 'convex/values';
import {
  assertInternal,
  CLI_TOKEN_EXPIRED,
  cliTokenExpired,
  mutation,
  newCliTokenName,
  query,
  requireActiveUser,
  requireSessionUser,
  type DataModel,
  type DbReader,
} from './lib.ts';

export const authenticateOAuth = mutation({
  args: {
    secret: v.string(),
    provider: v.union(v.literal('github'), v.literal('cas'), v.literal('local')),
    externalId: v.string(),
    login: v.string(),
    name: v.string(),
    email: v.optional(v.string()),
    avatarUrl: v.optional(v.string()),
    isOrgMember: v.optional(v.boolean()),
    isBootstrapAdmin: v.boolean(),
    isAdminLogin: v.optional(v.boolean()),
    inviteToken: v.optional(v.string()),
    sessionTokenHash: v.string(),
    sessionExpiresAt: v.number(),
  },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    const login = args.login.trim().toLowerCase();
    const now = Date.now();
    const admin =
      args.isBootstrapAdmin ||
      (args.isAdminLogin === true &&
        !(await ctx.db
          .query('users')
          .filter((q) => q.eq(q.field('role'), 'admin'))
          .first()));
    const user = await ctx.db
      .query('users')
      .withIndex('by_provider_external', (q) => q.eq('provider', args.provider).eq('externalId', args.externalId))
      .first();
    if (user) {
      if (user.status !== 'active') throw new Error('account disabled');
      await ctx.db.patch(user._id, {
        login,
        name: args.name.trim() || user.name,
        email: args.email || user.email,
        avatarUrl: args.avatarUrl || user.avatarUrl,
        role: admin ? 'admin' : user.role,
        isOrgMember: args.isOrgMember ?? user.isOrgMember,
        lastLoginAt: now,
      });
      await ctx.db.insert('sessions', {
        tokenHash: args.sessionTokenHash,
        userId: user._id,
        expiresAt: args.sessionExpiresAt,
        createdAt: now,
      });
      return { user: await ctx.db.get(user._id) };
    }
    const allowedEntry = await ctx.db
      .query('allowlist')
      .withIndex('by_login', (q) => q.eq('login', login))
      .first();
    let matchedInvite = null;
    if (args.inviteToken) {
      const invite = await ctx.db
        .query('invites')
        .withIndex('by_token', (q) => q.eq('token', args.inviteToken!))
        .first();
      if (invite && !invite.revoked && invite.usedCount < invite.maxUses && (!invite.expiresAt || invite.expiresAt > now)) {
        matchedInvite = invite;
      }
    }
    if (!admin && !args.isOrgMember && !allowedEntry && !matchedInvite) {
      throw new Error(args.inviteToken ? 'this invite link no longer works, ask for a new one' : 'membership in the group organization or an invite is required');
    }
    if (matchedInvite) {
      await ctx.db.patch(matchedInvite._id, { usedCount: matchedInvite.usedCount + 1 });
    }
    const userId = await ctx.db.insert('users', {
      provider: args.provider,
      externalId: args.externalId,
      login,
      name: args.name.trim() || login,
      email: args.email,
      avatarUrl: args.avatarUrl,
      role: admin ? 'admin' : 'member',
      status: 'active',
      createdAt: now,
      lastLoginAt: now,
      isOrgMember: args.isOrgMember ?? false,
    });
    await ctx.db.insert('sessions', {
      tokenHash: args.sessionTokenHash,
      userId,
      expiresAt: args.sessionExpiresAt,
      createdAt: now,
    });
    const created = await ctx.db.get(userId);
    return { user: created };
  },
});

export const whoami = query({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    try {
      return await requireActiveUser(ctx.db, args.tokenHash);
    } catch (e) {
      return (e as Error).message === CLI_TOKEN_EXPIRED ? { expired: true as const } : null;
    }
  },
});

export const signOut = mutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query('sessions')
      .withIndex('by_token_hash', (q) => q.eq('tokenHash', args.tokenHash))
      .first();
    if (session) await ctx.db.delete(session._id);
    return { ok: true };
  },
});

export const setLogo = mutation({
  args: { tokenHash: v.string(), name: v.union(v.literal('lockup'), v.literal('logo')), choice: v.string() },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    await ctx.db.patch(user._id, { logos: { ...user.logos, [args.name]: args.choice } });
    return { ok: true };
  },
});

export const createCliToken = mutation({
  args: {
    sessionTokenHash: v.string(),
    cliTokenHash: v.string(),
    name: v.string(),
  },
  handler: async (ctx, args) => {
    const user = await requireSessionUser(ctx.db, args.sessionTokenHash);
    const now = Date.now();
    const id = await ctx.db.insert('cliTokens', {
      tokenHash: args.cliTokenHash,
      userId: user._id,
      name: newCliTokenName(args.name, await listedTokens(ctx.db, user._id), now),
      revoked: false,
      createdAt: now,
    });
    return { id };
  },
});

export const touchCliToken = mutation({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    const cli = await ctx.db
      .query('cliTokens')
      .withIndex('by_token_hash', (q) => q.eq('tokenHash', args.tokenHash))
      .first();
    const now = Date.now();
    if (cli && !cli.revoked && !cliTokenExpired(cli, now) && now - (cli.lastUsedAt ?? 0) >= 60_000) await ctx.db.patch(cli._id, { lastUsedAt: now });
    return { ok: true };
  },
});

export const listCliTokens = query({
  args: { tokenHash: v.string() },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const now = Date.now();
    return (await listedTokens(ctx.db, user._id)).map(({ _id, name, createdAt, lastUsedAt }) => ({
      id: _id,
      name,
      expired: cliTokenExpired({ createdAt, lastUsedAt }, now),
      createdAt,
      lastUsedAt,
    }));
  },
});

export const revokeCliToken = mutation({
  args: { tokenHash: v.string(), id: v.id('cliTokens') },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const item = await ctx.db.get(args.id);
    if (!item || (item.userId !== user._id && user.role !== 'admin')) throw new Error('token not found');
    await ctx.db.delete(item._id);
    return { ok: true };
  },
});

async function listedTokens(db: DbReader, userId: DataModel['users']['document']['_id']) {
  const rows = await db
    .query('cliTokens')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .collect();
  return rows.filter((t) => !t.revoked);
}
