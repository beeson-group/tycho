import { spawnSync } from 'node:child_process';
import { basename, join, resolve } from 'node:path';

const INSTALLED_APPS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall';
const folder = resolve(process.execPath, '..', '..');
const update = (change: string) => spawnSync(join(folder, 'Update.exe'), [change, basename(process.execPath)]);
const install = () => {
  update('--createShortcut');
  const reg = join(process.env.SystemRoot!, 'System32', 'reg.exe');
  spawnSync(reg, ['add', `${INSTALLED_APPS}\\${basename(folder)}`, '/v', 'DisplayIcon', '/d', process.execPath, '/f']);
};
const EVENTS = new Map([
  ['--squirrel-install', install],
  ['--squirrel-updated', install],
  ['--squirrel-uninstall', () => update('--removeShortcut')],
  ['--squirrel-obsolete', () => {}],
]);

export function isSquirrelEvent(argument = ''): boolean {
  EVENTS.get(argument)?.();
  return EVENTS.has(argument);
}
