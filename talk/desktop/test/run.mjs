import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electron from 'electron';
import { desktopOf, until } from '../../app/test/helpers/devices.mjs';
import { registrationOf, syncServer } from '../../app/test/helpers/sync.mjs';
import { packageApp } from '../package.mjs';

const LIMIT_MS = 90_000;
const MEASURE_MS = 240_000;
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
  const other = await desktopOf(after, server);
  for (const title of TALKS) await other.ask('/api/projects', 'POST', { title, template: 'demo' });
  await other.ask('/api/device/sign-in', 'POST');
  await until(() => other.isSettled(), 'the talks of the other device to be sent');
  const { clientId, clientSecret, github, githubApi } = registrationOf(server);
  return {
    TYCHO_TALK_GITHUB_DESKTOP_CLIENT_ID: clientId,
    TYCHO_TALK_GITHUB_DESKTOP_CLIENT_SECRET: clientSecret,
    TYCHO_TALK_DESKTOP_SERVER: server.url,
    TYCHO_TALK_GITHUB_HOST: github,
    TYCHO_TALK_GITHUB_API_BASE: githubApi,
    TYCHO_DESKTOP_TEST_TALKS: TALKS.join(),
  };
}
const account = talk ? {} : await signedInElsewhere();
const program = packaged ? join(packageApp(dir, { main: 'desktop/test/app/main.ts', more: ['desktop/test'] }), 'Contents', 'MacOS', 'Electron') : electron;
const child = spawn(program, [...(packaged ? [] : [join(import.meta.dirname, talk ? 'measure' : 'app')]), ...only], { stdio: 'inherit', env: { ...process.env, ...account, TYCHO_DESKTOP_TEST_DIR: dir, TYCHO_DESKTOP_TEST_PICTURES: pictures, TYCHO_DESKTOP_TEST_TALK: talk && resolve(talk) } });
const late = setTimeout(() => child.kill('SIGKILL'), talk ? MEASURE_MS : LIMIT_MS);
child.on('exit', async (code, signal) => {
  clearTimeout(late);
  for (const end of ends) await end();
  rmSync(dir, { recursive: true, force: true });
  if (signal) process.stderr.write(`the app was ended by ${signal}\n`);
  process.exitCode = code ?? 1;
});
