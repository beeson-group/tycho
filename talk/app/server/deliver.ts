import { randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { access, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

export const askToDeliver = (to: string): Promise<void> => access(dirname(to), constants.W_OK);

export async function deliver(file: string, to: string, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  try {
    return await rename(file, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
  }
  const part = join(dirname(to), `.${randomUUID()}.part`);
  try {
    await pipeline(createReadStream(file), createWriteStream(part, { flags: 'wx' }), { signal });
    await rename(part, to);
  } catch (e) {
    await rm(part, { force: true });
    throw e;
  }
}
