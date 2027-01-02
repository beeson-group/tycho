import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import electron from 'electron';
import { computer } from '../../app/test/helpers/computer.mjs';
import { desktopOf, until } from '../../app/test/helpers/devices.mjs';
import { github } from '../../app/test/helpers/github.mjs';
import { gateTo } from '../../app/test/helpers/large.mjs';
import { syncServer } from '../../app/test/helpers/sync.mjs';
import { packageApp, programOf } from '../package.mjs';
import { makeCertificate } from './release-server.mjs';

const LIMIT_MS = 360_000;
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-desktop-')));
const args = process.argv.slice(2);
const only = args.filter((arg) => arg.startsWith('--only='));
const talk = args.find((arg) => arg.startsWith('--measure='))?.slice('--measure='.length);
const pictures = args.find((arg) => !arg.startsWith('--')) ?? '';
if (pictures) mkdirSync(pictures, { recursive: true });
const packaged = args.includes('--packaged');

const TALKS = ['Lunar Transfers', 'Group Meeting'];
const ends = [];
async function signedInElsewhere() {
  const after = { after: (end) => ends.unshift(end) };
  const server = await syncServer(after);
  const gate = await gateTo(after, server);
  const other = await desktopOf(after, server);
  for (const title of TALKS) await other.ask('/api/projects', 'POST', { title, template: 'demo' });
  await other.ask('/api/device/sign-in', 'POST');
  await until(() => other.isSettled(), 'the talks of the other device to be sent').catch((e) => {
    throw new Error(`${e.message}\n${other.logs.join('\n')}`);
  });
  const { clientId, clientSecret, github: host, githubApi, server: url } = gate.registration;
  return {
    TYCHO_TALK_GITHUB_DESKTOP_CLIENT_ID: clientId,
    TYCHO_TALK_GITHUB_DESKTOP_CLIENT_SECRET: clientSecret,
    TYCHO_TALK_DESKTOP_SERVER: url,
    TYCHO_TALK_GITHUB_HOST: host,
    TYCHO_TALK_GITHUB_API_BASE: githubApi,
    TYCHO_DESKTOP_TEST_TALKS: TALKS.join(),
  };
}
const program = packaged ? programOf(packageApp(dir, { main: 'desktop/test/app/start.ts', more: ['desktop/test', 'desktop/publish.mjs'] })) : electron;
const env = { TYCHO_DESKTOP_TEST_DIR: dir, TYCHO_DESKTOP_TEST_PACKAGED: String(packaged), TYCHO_TALK_TEXBIN: dir, TYCHO_DESKTOP_TEST_PICTURES: pictures, TYCHO_DESKTOP_TEST_TALK: talk && resolve(talk) };
if (!talk) {
  Object.assign(env, await signedInElsewhere());
  const test = { after: (end) => ends.unshift(end) };
  const machine = computer(test, { git: !packaged });
  const { url } = await github(test, machine, { certificate: makeCertificate() });
  Object.assign(env, { TYCHO_DESKTOP_TEST_GIT: machine.GIT, TYCHO_DESKTOP_TEST_PATH: process.env.PATH, TYCHO_DESKTOP_TEST_REMOTE: machine.remote('ann/orbits') });
  const config = `[user]\n\tname = Ann Lee\n\temail = ann@example.com\n[url "${url}/"]\n\tinsteadOf = https://github.com/\n[http "${url}/"]\n\tsslVerify = false\n`;
  writeFileSync(join(machine.home, '.gitconfig'), config);
  if (packaged && process.platform === 'win32') env.PATH = process.env.PATH.split(delimiter).filter((at) => !existsSync(join(at, 'git.exe'))).join(delimiter);
}
const child = spawn(program, [...(packaged ? [] : [join(import.meta.dirname, talk ? 'measure' : 'app')]), ...only], { stdio: 'inherit', env: { ...process.env, ...env } });
const late = setTimeout(() => child.kill('SIGKILL'), LIMIT_MS);
child.on('exit', async (code, signal) => {
  clearTimeout(late);
  for (const end of ends) await end();
  rmSync(dir, { recursive: true, force: true });
  if (signal) process.stderr.write(`the app was ended by ${signal}\n`);
  process.exitCode = code ?? 1;
});
