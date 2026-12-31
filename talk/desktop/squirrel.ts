import { spawnSync } from 'node:child_process';
import { basename, resolve } from 'node:path';

const EVENTS = new Map([
  ['--squirrel-install', '--createShortcut'],
  ['--squirrel-updated', '--createShortcut'],
  ['--squirrel-uninstall', '--removeShortcut'],
  ['--squirrel-obsolete', null],
]);

const FILES_IN_USE_MS = 3000;

export function isSquirrelEvent(argument = ''): boolean {
  const change = EVENTS.get(argument);
  if (change) spawnSync(resolve(process.execPath, '..', '..', 'Update.exe'), [change, basename(process.execPath)]);
  if (argument === '--squirrel-uninstall') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, FILES_IN_USE_MS);
  return change !== undefined;
}
