import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electron from 'electron';
import { computer } from '../../app/test/helpers/computer.mjs';
import { packageApp, programOf } from '../package.mjs';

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
if (!talk) computer({ after: (run) => left.push(run) });
const child = spawn(program, [...(packaged ? [] : [join(import.meta.dirname, talk ? 'measure' : 'app')]), ...only], { stdio: 'inherit', env: { ...process.env, TYCHO_DESKTOP_TEST_DIR: dir, TYCHO_DESKTOP_TEST_PICTURES: pictures, TYCHO_DESKTOP_TEST_TALK: talk && resolve(talk) } });
const late = setTimeout(() => child.kill('SIGKILL'), LIMIT_MS);
child.on('exit', (code, signal) => {
  clearTimeout(late);
  rmSync(dir, { recursive: true, force: true });
  for (const run of left) run();
  if (signal) process.stderr.write(`the app was ended by ${signal}\n`);
  process.exitCode = code ?? 1;
});
