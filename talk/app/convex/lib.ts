import { mutationGeneric, queryGeneric, type GenericDatabaseReader, type GenericDatabaseWriter, type MutationBuilder, type QueryBuilder } from 'convex/server';
import type { DataModelFromSchemaDefinition } from 'convex/server';
import type schema from './schema.ts';

export type DataModel = DataModelFromSchemaDefinition<typeof schema>;
export type DbReader = GenericDatabaseReader<DataModel>;
export type DbWriter = GenericDatabaseWriter<DataModel>;
export const query = queryGeneric as QueryBuilder<DataModel, 'public'>;
export const mutation = mutationGeneric as MutationBuilder<DataModel, 'public'>;

export type EffectiveRole = 'admin' | 'owner' | 'editor' | 'viewer';

export function assertInternal(secret: string): void {
  const expected = process.env.TYCHO_TALK_INTERNAL_SECRET ?? '';
  if (!expected || secret !== expected) throw new Error('unauthorized internal call');
}

export async function requireActiveUser(db: DbReader, tokenHash: string) {
  const now = Date.now();
  const session = await db
    .query('sessions')
    .withIndex('by_token_hash', (q) => q.eq('tokenHash', tokenHash))
    .first();
  if (session && session.expiresAt > now) {
    const user = await db.get(session.userId);
    if (!user || user.status !== 'active') throw new Error('account disabled');
    return user;
  }
  const cli = await db
    .query('cliTokens')
    .withIndex('by_token_hash', (q) => q.eq('tokenHash', tokenHash))
    .first();
  if (cli && !cli.revoked) {
    const user = await db.get(cli.userId);
    if (!user || user.status !== 'active') throw new Error('account disabled');
    return user;
  }
  throw new Error('sign in required');
}

export async function requireSessionUser(db: DbReader, tokenHash: string) {
  const session = await db
    .query('sessions')
    .withIndex('by_token_hash', (q) => q.eq('tokenHash', tokenHash))
    .first();
  if (!session || session.expiresAt <= Date.now()) throw new Error('creating a CLI token needs a browser session');
  const user = await db.get(session.userId);
  if (!user || user.status !== 'active') throw new Error('account disabled');
  return user;
}

export async function requireAdmin(db: DbReader, tokenHash: string) {
  const user = await requireActiveUser(db, tokenHash);
  if (user.role !== 'admin') throw new Error('admin permission required');
  return user;
}

export async function effectiveRole(
  db: DbReader,
  user: { _id: DataModel['users']['document']['_id']; role: 'admin' | 'member' },
  projectId: DataModel['projects']['document']['_id'],
): Promise<EffectiveRole | null> {
  const project = await db.get(projectId);
  if (!project || project.archived) return null;
  if (user.role === 'admin') return 'admin';
  if (project.ownerId === user._id) return 'owner';
  const membership = await db
    .query('memberships')
    .withIndex('by_project_user', (q) => q.eq('projectId', projectId).eq('userId', user._id))
    .first();
  if (!membership || membership.status !== 'accepted') return null;
  return membership.role;
}

export function canManageProject(role: EffectiveRole | null): boolean {
  return role === 'admin' || role === 'owner';
}

export function canEditProject(role: EffectiveRole | null): boolean {
  return role === 'admin' || role === 'owner' || role === 'editor';
}
