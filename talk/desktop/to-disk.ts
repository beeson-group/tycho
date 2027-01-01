import { closeSync, fsyncSync, openSync, statSync } from 'node:fs';
import { open } from 'node:fs/promises';

const IS_WINDOWS = process.platform === 'win32';
const flagFor = (path: string) => (!IS_WINDOWS ? 'r' : statSync(path).isDirectory() ? null : 'r+');

export function syncToDiskNow(path: string): void {
  const flag = flagFor(path);
  if (!flag) return;
  const fd = openSync(path, flag);
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export async function syncToDisk(path: string): Promise<void> {
  const flag = flagFor(path);
  if (!flag) return;
  const handle = await open(path, flag);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
