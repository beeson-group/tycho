import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';

export default defineSchema({
  users: defineTable({
    provider: v.union(v.literal('github'), v.literal('cas'), v.literal('local')),
    externalId: v.string(),
    login: v.string(),
    name: v.string(),
    email: v.optional(v.string()),
    avatarUrl: v.optional(v.string()),
    role: v.union(v.literal('admin'), v.literal('member')),
    status: v.union(v.literal('active'), v.literal('disabled')),
    createdAt: v.number(),
    lastLoginAt: v.number(),
    isOrgMember: v.optional(v.boolean()),
    logos: v.optional(v.object({ lockup: v.optional(v.string()), logo: v.optional(v.string()) })),
    storageLimitBytes: v.optional(v.number()),
  })
    .index('by_login', ['login'])
    .index('by_provider_external', ['provider', 'externalId']),

  sessions: defineTable({
    tokenHash: v.string(),
    userId: v.id('users'),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index('by_token_hash', ['tokenHash'])
    .index('by_user', ['userId']),

  cliTokens: defineTable({
    tokenHash: v.string(),
    userId: v.id('users'),
    name: v.string(),
    revoked: v.boolean(),
    createdAt: v.number(),
    lastUsedAt: v.optional(v.number()),
  })
    .index('by_token_hash', ['tokenHash'])
    .index('by_user', ['userId']),

  allowlist: defineTable({
    login: v.string(),
    addedBy: v.id('users'),
    note: v.optional(v.string()),
    createdAt: v.number(),
  }).index('by_login', ['login']),

  invites: defineTable({
    token: v.string(),
    createdBy: v.id('users'),
    maxUses: v.number(),
    usedCount: v.number(),
    expiresAt: v.optional(v.number()),
    revoked: v.boolean(),
    createdAt: v.number(),
  }).index('by_token', ['token']),

  projects: defineTable({
    slug: v.string(),
    title: v.string(),
    kind: v.union(v.literal('talk'), v.literal('poster')),
    ownerId: v.id('users'),
    themeVersion: v.string(),
    showLinkEnabled: v.boolean(),
    showLinkToken: v.optional(v.string()),
    githubRepo: v.optional(v.string()),
    githubBranch: v.optional(v.string()),
    autoBackupMinutes: v.optional(v.number()),
    sizeBytes: v.optional(v.number()),
    archived: v.boolean(),
    deletedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_slug', ['slug'])
    .index('by_owner', ['ownerId'])
    .index('by_show_token', ['showLinkToken']),

  memberships: defineTable({
    projectId: v.id('projects'),
    userId: v.id('users'),
    role: v.union(v.literal('owner'), v.literal('editor'), v.literal('viewer')),
    status: v.union(v.literal('pending'), v.literal('accepted')),
    invitedBy: v.id('users'),
    createdAt: v.number(),
    acceptedAt: v.optional(v.number()),
  })
    .index('by_project', ['projectId'])
    .index('by_user', ['userId'])
    .index('by_project_user', ['projectId', 'userId']),

  exportJobs: defineTable({
    projectId: v.id('projects'),
    userId: v.id('users'),
    format: v.union(v.literal('pdf'), v.literal('pptx'), v.literal('single'), v.literal('zip')),
    mode: v.union(v.literal('dark'), v.literal('light')),
    status: v.union(v.literal('queued'), v.literal('running'), v.literal('done'), v.literal('failed')),
    progress: v.number(),
    message: v.optional(v.string()),
    fileName: v.optional(v.string()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_project_created', ['projectId', 'createdAt'])
    .index('by_status', ['status']),
});
