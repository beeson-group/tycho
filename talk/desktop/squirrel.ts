import { app } from 'electron';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const folder = resolve(process.execPath, '..', '..');
const program = basename(process.execPath);
const programOfEveryVersion = join(folder, program);
const update = (change: string) => spawnSync(join(folder, 'Update.exe'), [change, program]);
const EVENTS = new Map([
  ['--squirrel-install', () => void update('--createShortcut')],
  ['--squirrel-updated', () => void update('--createShortcut')],
  [
    '--squirrel-uninstall',
    () => {
      update('--removeShortcut');
      app.setLoginItemSettings({ openAtLogin: false });
    },
  ],
  ['--squirrel-obsolete', () => {}],
]);

export const LOGIN_ITEM = { path: existsSync(programOfEveryVersion) ? programOfEveryVersion : process.execPath };

export function isSquirrelEvent(argument = ''): boolean {
  EVENTS.get(argument)?.();
  return EVENTS.has(argument);
}
