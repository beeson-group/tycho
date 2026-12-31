export const MAX_TITLE = 200;
export const MAX_NAME = 100;
export const MAX_NOTE = 1000;

export function capped(text: string, max: number, what: string): string {
  if (text.length > max) throw new Error(`${what} is longer than ${max} characters`);
  return text;
}

export const DELETED_KEPT_DAYS = 30;

type Deletable = { archived: boolean; deletedAt?: number };

export const restorable = (project: Deletable, now: number): boolean =>
  project.archived && project.deletedAt !== undefined && now - project.deletedAt < DELETED_KEPT_DAYS * 86_400_000;

export const expired = (project: Deletable, now: number): boolean => project.archived && project.deletedAt !== undefined && !restorable(project, now);

export const MAX_CLI_TOKENS = 10;
export const CLI_TOKEN_IDLE_DAYS = 90;
export const CLI_TOKEN_EXPIRED = `This CLI token expired after ${CLI_TOKEN_IDLE_DAYS} days without use. Sign in to the dashboard and create a new one under CLI tokens in the account menu.`;
export const CLI_TOKEN_LIMIT = `You have ${MAX_CLI_TOKENS} CLI tokens, which is the limit. Delete one to create a new one.`;
export const CLI_TOKEN_TAKEN = 'One of your CLI tokens already has this name. Choose another name.';

type CliTokenUse = { name: string; createdAt: number; lastUsedAt?: number };

export const cliTokenExpired = (token: Omit<CliTokenUse, 'name'>, now: number): boolean =>
  now - (token.lastUsedAt ?? token.createdAt) >= CLI_TOKEN_IDLE_DAYS * 86_400_000;

const tokenNameKey = (name: string) => name.trim().toLowerCase();

export function freeCliTokenName(names: string[]): string {
  const taken = new Set(names.map(tokenNameKey));
  let n = 1;
  while (taken.has(tokenNameKey(n === 1 ? 'Laptop' : `Laptop ${n}`))) n++;
  return n === 1 ? 'Laptop' : `Laptop ${n}`;
}

export function newCliTokenName(name: string, listed: CliTokenUse[], now: number): string {
  if (listed.length >= MAX_CLI_TOKENS) throw new Error(CLI_TOKEN_LIMIT);
  const label = capped(name.trim() || freeCliTokenName(listed.map((t) => t.name)), MAX_NAME, 'the name of a token');
  if (listed.some((t) => !cliTokenExpired(t, now) && tokenNameKey(t.name) === tokenNameKey(label))) throw new Error(CLI_TOKEN_TAKEN);
  return label;
}
