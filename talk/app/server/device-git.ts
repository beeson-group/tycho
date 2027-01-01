import { execFile, spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { userInfo } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

export type DeviceGit = { file: string; env: NodeJS.ProcessEnv; inside?: boolean };

const MARK = 'tycho-talk-environment';
const LIMIT_MS = 10_000;
const OLDEST = [2, 38];
const NOT_KEPT = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'];

const answer = (file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> =>
  promisify(execFile)(file, args, { env, timeout: LIMIT_MS, windowsHide: true }).then(
    ({ stdout }) => stdout.trim(),
    () => '',
  );

function loginShell(shell: string, limit: number): Promise<string> {
  return new Promise((done) => {
    const child = spawn(shell, [/csh$/.test(shell) ? '-ic' : '-ilc', `echo ${MARK}; /usr/bin/env -0; echo ${MARK}`], {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let text = '';
    const late = setTimeout(() => {
      done('');
      try {
        if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid!, 'SIGKILL');
      } catch {}
    }, limit);
    const end = () => {
      clearTimeout(late);
      done(text);
    };
    child.stdout.setEncoding('utf8').on('data', (part: string) => {
      text += part;
      if (text.split(`${MARK}\n`).length !== 3) return;
      done(text);
      child.stdout.destroy();
    });
    child.on('close', end);
    child.on('error', end);
  });
}

async function shellEnv(platform: string, limit: number): Promise<NodeJS.ProcessEnv> {
  const shell = platform === 'win32' ? null : process.env.SHELL || userInfo().shell;
  const listed = shell ? (await loginShell(shell, limit)).split(`${MARK}\n`)[1] : undefined;
  const env = listed
    ? Object.fromEntries(
        listed
          .split('\0')
          .filter(Boolean)
          .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
      )
    : { ...process.env };
  for (const name of NOT_KEPT) delete env[name];
  return env;
}

export async function findGit({
  platform = process.platform as string,
  apple = '/usr/bin/git',
  xcodeSelect = '/usr/bin/xcode-select',
  limit = LIMIT_MS,
} = {}): Promise<DeviceGit | null> {
  const env = await shellEnv(platform, limit);
  const program = platform === 'win32' ? 'git.exe' : 'git';
  const path = env[Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? ''] ?? '';
  for (const folder of path.split(delimiter).filter(isAbsolute)) {
    let file = join(folder, program);
    if (!existsSync(file)) continue;
    if (platform === 'darwin' && realpathSync(file) === apple) {
      const tools = await answer(xcodeSelect, ['-p']);
      if (!tools) continue;
      file = join(tools, 'usr', 'bin', 'git');
    }
    const [major = 0, minor = 0] =
      /^git version (\d+)\.(\d+)/
        .exec(await answer(file, ['--version'], env))
        ?.slice(1)
        .map(Number) ?? [];
    if (major > OLDEST[0]! || (major === OLDEST[0] && minor >= OLDEST[1]!)) return { file, env };
  }
  const { resourcesPath: resources = '' } = process as { resourcesPath?: string };
  const inside = platform === 'darwin' ? join(resources, '..', 'Helpers') : join(resources, 'git');
  const file = join(inside, program);
  return existsSync(file) ? { file, env: { ...env, GIT_EXEC_PATH: inside, GIT_TEMPLATE_DIR: '' }, inside: true } : null;
}
