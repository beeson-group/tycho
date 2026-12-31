import { open } from 'node:fs/promises';
import type { Swap } from './sync-calls.ts';

export async function swapped(from: string, to: string, [was, now]: Swap, size = 1024 * 1024): Promise<void> {
  const [old, next] = [Buffer.from(was), Buffer.from(now)];
  if (old.length !== next.length) throw new Error('the two names are not of one length');
  const input = await open(from, 'r');
  const output = await open(to, 'w', 0o600);
  try {
    const buffer = Buffer.alloc(size);
    for (let kept = 0; ;) {
      const { bytesRead } = await input.read(buffer, kept, buffer.length - kept);
      const held = kept + bytesRead;
      for (let at = buffer.indexOf(old); at >= 0 && at + old.length <= held; at = buffer.indexOf(old, at + old.length)) next.copy(buffer, at);
      const done = bytesRead ? Math.max(0, held - old.length + 1) : held;
      await output.writeFile(buffer.subarray(0, done));
      buffer.copyWithin(0, done, held);
      kept = held - done;
      if (!bytesRead) break;
    }
    await output.sync();
  } finally {
    await Promise.all([input.close(), output.close()]);
  }
}
