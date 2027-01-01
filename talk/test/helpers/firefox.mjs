import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

const APPS = ['Firefox', 'Firefox Developer Edition', 'Firefox Nightly'];

const has = (dir, name) => !!dir && (existsSync(join(dir, name)) || existsSync(join(dir, `${name}.exe`)));

export const onPath = (name, env = process.env) => (env.PATH ?? '').split(delimiter).some((dir) => has(dir, name));

export function firefoxSkip(env = process.env, platform = process.platform) {
  if (env.CI) return false;
  if (env.GECKOWEBDRIVER ? !has(env.GECKOWEBDRIVER, 'geckodriver') : !onPath('geckodriver', env)) return 'geckodriver is not installed';
  const installed =
    !!env.FIREFOX_PATH ||
    onPath('firefox', env) ||
    [env.ProgramFiles, env.LOCALAPPDATA].some((dir) => !!dir && has(join(dir, 'Mozilla Firefox'), 'firefox')) ||
    (platform === 'darwin' && ['/Applications', join(homedir(), 'Applications')].some((dir) => APPS.some((app) => existsSync(join(dir, `${app}.app`)))));
  return !installed && 'Firefox is not installed';
}
