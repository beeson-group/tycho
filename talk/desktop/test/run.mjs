import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import electron from 'electron';
import { computer } from '../../app/test/helpers/computer.mjs';
import { github } from '../../app/test/helpers/github.mjs';
import { packageApp, programOf } from '../package.mjs';
import { makeCertificate } from './release-server.mjs';

const LIMIT_MS = 180_000;
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-desktop-')));
const args = process.argv.slice(2);
const only = args.filter((arg) => arg.startsWith('--only='));
const talk = args.find((arg) => arg.startsWith('--measure='))?.slice('--measure='.length);
const pictures = args.find((arg) => !arg.startsWith('--')) ?? '';
if (pictures) mkdirSync(pictures, { recursive: true });
const packaged = args.includes('--packaged');
const program = packaged ? programOf(packageApp(dir, { main: 'desktop/test/app/main.ts', more: ['desktop/test', 'desktop/publish.mjs'] })) : electron;
const left = [];
const env = { TYCHO_DESKTOP_TEST_DIR: dir, TYCHO_DESKTOP_TEST_PICTURES: pictures, TYCHO_DESKTOP_TEST_TALK: talk && resolve(talk) };
if (!talk) {
  const test = { after: (run) => left.push(run) };
  const machine = computer(test, { git: !packaged });
  const { url } = await github(test, machine, { certificate: makeCertificate() });
  Object.assign(env, { TYCHO_DESKTOP_TEST_GIT: machine.GIT, TYCHO_DESKTOP_TEST_PATH: process.env.PATH, TYCHO_DESKTOP_TEST_REMOTE: machine.remote('ann/orbits') });
  const config = `[user]\n\tname = Ann Lee\n\temail = ann@example.com\n[url "${url}/"]\n\tinsteadOf = https://github.com/\n[http "${url}/"]\n\tsslVerify = false\n`;
  writeFileSync(join(machine.home, '.gitconfig'), config);
  if (packaged && process.platform === 'win32') env.PATH = process.env.PATH.split(delimiter).filter((at) => !existsSync(join(at, 'git.exe'))).join(delimiter);
}
const child = spawn(program, [...(packaged ? [] : [join(import.meta.dirname, talk ? 'measure' : 'app')]), ...only], { stdio: 'inherit', env: { ...process.env, ...env } });
const late = setTimeout(() => child.kill('SIGKILL'), LIMIT_MS);
child.on('exit', (code, signal) => {
  clearTimeout(late);
  rmSync(dir, { recursive: true, force: true });
  for (const run of left) run();
  if (signal) process.stderr.write(`the app was ended by ${signal}\n`);
  process.exitCode = code ?? 1;
});
