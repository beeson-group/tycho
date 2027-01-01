import { app } from 'electron';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const INSTALLED_APPS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
export const folder = resolve(process.execPath, '..', '..');
const program = basename(process.execPath);
const programOfEveryVersion = join(folder, program);
const updateProgram = join(folder, 'Update.exe');
const update = (change: string) => spawnSync(updateProgram, [change, program]);
const install = () => {
  update('--createShortcut');
  const reg = join(process.env.SystemRoot!, 'System32', 'reg.exe');
  spawnSync(reg, ['add', `${INSTALLED_APPS}\\${basename(folder)}`, '/v', 'DisplayIcon', '/d', process.execPath, '/f']);
};
const uninstall = () => {
  update('--removeShortcut');
  app.setLoginItemSettings({ openAtLogin: false });
};
const EVENTS = new Map([
  ['--squirrel-install', install],
  ['--squirrel-updated', install],
  ['--squirrel-uninstall', uninstall],
  ['--squirrel-obsolete', () => {}],
]);

export const isInstalled = () => existsSync(updateProgram);
export const LOGIN_ITEM = { path: existsSync(programOfEveryVersion) ? programOfEveryVersion : process.execPath };

export function isSquirrelEvent(argument = ''): boolean {
  EVENTS.get(argument)?.();
  return EVENTS.has(argument);
}
