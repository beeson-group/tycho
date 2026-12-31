import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electron from 'electron';
import { desktopOf, until } from '../../app/test/helpers/devices.mjs';
import { CHANGES, changing, gateTo, largeDeck } from '../../app/test/helpers/large.mjs';
import { syncServer } from '../../app/test/helpers/sync.mjs';
import { packageApp } from '../package.mjs';

const LIMIT_MS = 240_000;
const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-desktop-')));
const args = process.argv.slice(2);
const only = args.filter((arg) => arg.startsWith('--only='));
const talk = args.find((arg) => arg.startsWith('--measure='))?.slice('--measure='.length);
const pictures = args.find((arg) => !arg.startsWith('--')) ?? '';
if (pictures) mkdirSync(pictures, { recursive: true });
const packaged = args.includes('--packaged');
const threads = args.includes('--threads');

const TALKS = threads ? ['Large Talk'] : ['Lunar Transfers', 'Group Meeting'];
const ends = [];
const answers = {};
async function signedInElsewhere() {
  const after = { after: (end) => ends.unshift(end) };
  const server = await syncServer(after);
  const gate = await gateTo(after, server);
  const other = await desktopOf(after, server);
  const made = [];
  for (const title of TALKS) made.push((await other.ask('/api/projects', 'POST', { title, template: threads ? 'blank' : 'demo' })).project.id);
  const deck = join(other.device.dirOf(made[0]), 'index.html');
  if (threads) writeFileSync(deck, largeDeck(readFileSync(deck, 'utf8')));
  await other.ask('/api/device/sign-in', 'POST');
  await until(() => other.isSettled(), 'the talks of the other device to be sent');
  if (threads) {
    const { account } = other.syncing.sync.options;
    await other.close();
    const change = await changing(account);
    Object.assign(answers, {
      size: () => readFileSync(deck).length,
      changes: () => change(CHANGES),
      shut: () => gate.close(),
      open: () => (gate.open(), change(0)),
    });
  }
  const { clientId, clientSecret, github, githubApi, server: url } = gate.registration;
  return {
    TYCHO_TALK_GITHUB_DESKTOP_CLIENT_ID: clientId,
    TYCHO_TALK_GITHUB_DESKTOP_CLIENT_SECRET: clientSecret,
    TYCHO_TALK_DESKTOP_SERVER: url,
    TYCHO_TALK_GITHUB_HOST: github,
    TYCHO_TALK_GITHUB_API_BASE: githubApi,
    TYCHO_DESKTOP_TEST_TALKS: TALKS.join(),
  };
}
const account = talk ? {} : await signedInElsewhere();
const program = packaged ? join(packageApp(dir, { main: 'desktop/test/app/main.ts', more: ['desktop/test'] }), 'Contents', 'MacOS', 'Electron') : electron;
const child = spawn(program, [...(packaged ? [] : [join(import.meta.dirname, talk ? 'measure' : threads ? 'threads' : 'app')]), ...only], { stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: { ...process.env, ...account, TYCHO_DESKTOP_TEST_DIR: dir, TYCHO_DESKTOP_TEST_PICTURES: pictures, TYCHO_DESKTOP_TEST_TALK: talk && resolve(talk) } });
const late = setTimeout(() => child.kill('SIGKILL'), LIMIT_MS);
child.on('message', async ({ id, name }) => child.send({ id, answer: await answers[name]() }));
child.on('exit', async (code, signal) => {
  clearTimeout(late);
  for (const end of ends) await end();
  rmSync(dir, { recursive: true, force: true });
  if (signal) process.stderr.write(`the app was ended by ${signal}\n`);
  process.exitCode = code ?? 1;
});
