import { v } from 'convex/values';
import { assertInternal, effectiveRole, mutation, query, requireActiveUser } from './lib.ts';

export const enqueue = mutation({
  args: {
    tokenHash: v.string(),
    projectId: v.id('projects'),
    format: v.union(v.literal('pdf'), v.literal('pptx'), v.literal('single'), v.literal('zip')),
    mode: v.union(v.literal('dark'), v.literal('light')),
  },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const role = await effectiveRole(ctx.db, user, args.projectId);
    if (!role) throw new Error('access denied');
    const now = Date.now();
    const id = await ctx.db.insert('exportJobs', {
      projectId: args.projectId,
      userId: user._id,
      format: args.format,
      mode: args.mode,
      status: 'queued',
      progress: 0,
      createdAt: now,
      updatedAt: now,
    });
    const job = await ctx.db.get(id);
    return job ? { ...job, id } : null;
  },
});

export const updateJob = mutation({
  args: {
    secret: v.string(),
    jobId: v.id('exportJobs'),
    status: v.union(v.literal('queued'), v.literal('running'), v.literal('done'), v.literal('failed')),
    progress: v.number(),
    message: v.optional(v.string()),
    fileName: v.optional(v.string()),
    error: v.optional(v.string()),
    withoutRecordings: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    if (!(await ctx.db.get(args.jobId))) return { ok: true };
    await ctx.db.patch(args.jobId, {
      status: args.status,
      progress: args.progress,
      ...(args.message !== undefined ? { message: args.message } : {}),
      ...(args.fileName !== undefined ? { fileName: args.fileName } : {}),
      ...(args.error !== undefined ? { error: args.error } : {}),
      ...(args.withoutRecordings !== undefined ? { withoutRecordings: args.withoutRecordings } : {}),
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});

export const listForProject = query({
  args: { tokenHash: v.string(), projectId: v.id('projects') },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const role = await effectiveRole(ctx.db, user, args.projectId);
    if (!role) throw new Error('access denied');
    const jobs = await ctx.db
      .query('exportJobs')
      .withIndex('by_project_created', (q) => q.eq('projectId', args.projectId))
      .order('desc')
      .take(20);
    return jobs.map((j) => ({ ...j, id: j._id }));
  },
});

export const getForProject = query({
  args: { tokenHash: v.string(), projectId: v.id('projects'), jobId: v.string() },
  handler: async (ctx, args) => {
    const user = await requireActiveUser(ctx.db, args.tokenHash);
    const role = await effectiveRole(ctx.db, user, args.projectId);
    if (!role) throw new Error('access denied');
    const jobId = ctx.db.normalizeId('exportJobs', args.jobId);
    const job = jobId ? await ctx.db.get(jobId) : null;
    return job && job.projectId === args.projectId ? { ...job, id: job._id } : null;
  },
});

export const failStale = mutation({
  args: { secret: v.string(), error: v.string() },
  handler: async (ctx, args) => {
    assertInternal(args.secret);
    let count = 0;
    for (const status of ['queued', 'running'] as const) {
      const jobs = await ctx.db
        .query('exportJobs')
        .withIndex('by_status', (q) => q.eq('status', status))
        .collect();
      for (const job of jobs) {
        await ctx.db.patch(job._id, { status: 'failed', progress: 0, error: args.error, updatedAt: Date.now() });
        count++;
      }
    }
    return { count };
  },
});
