import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { folder } from './device.mjs';

const GIT = join(execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(), 'git');

export function program(file, ...lines) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, ['#!/bin/sh', ...lines, ''].join('\n'));
  chmodSync(file, 0o755);
  return file;
}

export function computer(t, { git = true, variables = {} } = {}) {
  const root = folder(t, 'tycho-computer-');
  const [home, bin, remotes, log, shells, before] = ['home', 'bin', 'remotes', 'git.log', 'shell.log', 'before'].map((name) => join(root, name));
  for (const dir of [home, bin, remotes]) mkdirSync(dir);
  const env = { HOME: home, PATH: git ? `${bin}:/usr/bin:/bin` : bin, TMPDIR: tmpdir(), GIT_CONFIG_NOSYSTEM: '1', FROM_LOGIN_SHELL: 'yes', ...variables };
  writeFileSync(
    join(home, '.gitconfig'),
    `[user]\n\tname = Ann Lee\n\temail = ann@example.com\n[url "${remotes}/"]\n\tinsteadOf = https://github.com/\n\tinsteadOf = git@github.com:\n`,
  );
  if (git)
    program(
      join(bin, 'git'),
      `if [ -x '${before}' ]; then '${before}' "$@"; fi`,
      `line=$(printf '%s\\037' "$GIT_OPTIONAL_LOCKS" "$GCM_INTERACTIVE$SSH_ASKPASS_REQUIRE\${GIT_ASKPASS-person}" "$@")`,
      `printf '%s\\036' "$line" >> '${log}'`,
      `exec '${GIT}' "$@"`,
    );
  const shell = program(
    join(root, 'login-shell'),
    `echo shell >> '${shells}'`,
    `echo 'Welcome'`,
    `exec /usr/bin/env -i ${Object.entries(env)
      .map(([key, value]) => `'${key}=${value}'`)
      .join(' ')} GIT_DIR=/nowhere GIT_INDEX_FILE=/nowhere /bin/sh -c "$2"`,
  );
  for (const [name, value] of Object.entries({ SHELL: shell, GIT_CONFIG_GLOBAL: join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1' })) {
    const was = process.env[name];
    process.env[name] = value;
    t.after(() => void (was === undefined ? delete process.env[name] : (process.env[name] = was)));
  }
  const run = (cwd, ...args) => execFileSync(GIT, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  return {
    root,
    home,
    bin,
    remotes,
    env,
    GIT,
    git: run,
    fails: (cwd, ...args) => assertFails(() => run(cwd, ...args)),
    shells: () => (existsSync(shells) ? readFileSync(shells, 'utf8').split('\n').length - 1 : 0),
    calls: () =>
      (existsSync(log) ? readFileSync(log, 'utf8') : '')
        .split('\x1e')
        .filter(Boolean)
        .map((line) => line.split('\x1f'))
        .map(([locks, asks, ...args]) => ({ locks, asks, args: args.slice(0, -1) })),
    forget: () => rmSync(log, { force: true }),
    justBefore: (command, ...lines) => program(before, `case " $* " in *" ${command} "*) rm '${before}';; *) exit 0;; esac`, `export GIT='${GIT}'`, ...lines),
    withoutLfs: () => {
      const git = join(bin, 'git');
      const real = readFileSync(git, 'utf8').split('\n').slice(1);
      program(git, `case " $* " in *' lfs '*) echo "git: 'lfs' is not a git command. See 'git --help'." >&2; exit 1;; esac`, ...real);
    },
    insideApp: (name = 'app') => {
      const resources = join(root, name, 'Resources');
      const inside = process.platform === 'darwin' ? join(root, name, 'Helpers') : join(resources, 'git');
      const git = program(join(inside, 'git'), `printf '%s\\036' "$*" >> '${log}'`, `exec '${GIT}' "$@"`);
      for (const helper of ['git-remote-http', 'git-remote-https', 'git-upload-pack', 'git-receive-pack']) symlinkSync(join(dirname(GIT), helper), join(inside, helper));
      process.resourcesPath = resources;
      t.after(() => void delete process.resourcesPath);
      return git;
    },
    remote: (repo) => {
      const dir = join(remotes, `${repo}.git`);
      run(root, 'init', '-q', '--bare', '-b', 'main', dir);
      return dir;
    },
  };
}

function assertFails(run) {
  try {
    run();
  } catch {
    return;
  }
  throw new Error('the command was to fail');
}
