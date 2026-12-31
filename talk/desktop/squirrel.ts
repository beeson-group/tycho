import { spawnSync } from 'node:child_process';
import { basename, resolve } from 'node:path';

const EVENTS = new Map([
  ['--squirrel-install', '--createShortcut'],
  ['--squirrel-updated', '--createShortcut'],
  ['--squirrel-uninstall', '--removeShortcut'],
  ['--squirrel-obsolete', null],
]);

export function isSquirrelEvent(argument = ''): boolean {
  const change = EVENTS.get(argument);
  if (change) spawnSync(resolve(process.execPath, '..', '..', 'Update.exe'), [change, basename(process.execPath)]);
  return change !== undefined;
}
