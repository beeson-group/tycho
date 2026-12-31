import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export type Registration = { clientId: string; clientSecret: string; server: string; github: string; githubApi: string };

export const REGISTRATION = 'registration.json';

const ENVIRONMENT = {
  clientId: 'TYCHO_TALK_GITHUB_DESKTOP_CLIENT_ID',
  clientSecret: 'TYCHO_TALK_GITHUB_DESKTOP_CLIENT_SECRET',
  server: 'TYCHO_TALK_DESKTOP_SERVER',
};
const GITHUB = { github: 'https://github.com', githubApi: 'https://api.github.com' };

export function registrationIn(env: NodeJS.ProcessEnv): Registration | null {
  const { clientId, clientSecret, server } = Object.fromEntries(
    Object.entries(ENVIRONMENT).map(([name, variable]) => [name, env[variable]?.trim().replace(/\/+$/, '') ?? '']),
  ) as Record<keyof typeof ENVIRONMENT, string>;
  if (!clientId || !clientSecret || !server) return null;
  return { clientId, clientSecret, server, github: env.TYCHO_TALK_GITHUB_HOST ?? GITHUB.github, githubApi: env.TYCHO_TALK_GITHUB_API_BASE ?? GITHUB.githubApi };
}

export function readRegistration(dir: string, env: NodeJS.ProcessEnv): Registration | null {
  const file = join(dir, REGISTRATION);
  if (!existsSync(file)) return registrationIn(env);
  return { ...(JSON.parse(readFileSync(file, 'utf8')) as Omit<Registration, keyof typeof GITHUB>), ...GITHUB };
}
