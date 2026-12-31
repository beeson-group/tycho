import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import electron from 'electron';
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
const program = packaged ? join(packageApp(dir, { main: 'desktop/test/app/main.ts', more: ['desktop/test'] }), 'Contents', 'MacOS', 'Electron') : electron;
const child = spawn(program, [...(packaged ? [] : [join(import.meta.dirname, talk ? 'measure' : 'app')]), ...only], { stdio: 'inherit', env: { ...process.env, TYCHO_DESKTOP_TEST_DIR: dir, TYCHO_DESKTOP_TEST_PICTURES: pictures, TYCHO_DESKTOP_TEST_TALK: talk && resolve(talk) } });
const late = setTimeout(() => child.kill('SIGKILL'), talk ? MEASURE_MS : LIMIT_MS);
child.on('exit', (code, signal) => {
  clearTimeout(late);
  rmSync(dir, { recursive: true, force: true });
  if (signal) process.stderr.write(`the app was ended by ${signal}\n`);
  process.exitCode = code ?? 1;
});
