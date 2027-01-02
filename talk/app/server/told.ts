import { realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';

const places = (dirs: string[]): string[] =>
  dirs.flatMap((dir) => {
    try {
      return [dir, realpathSync.native(dir)];
    } catch {
      return [dir];
    }
  });

const HERE = places([homedir(), tmpdir()]);

export function told(e: unknown, dirs: string[] = []): string | null {
  if (!(e instanceof Error) || !e.message) return null;
  const meant =
    e instanceof URIError || typeof (e as { status?: unknown }).status === 'number' || (Object.getPrototypeOf(e) === Error.prototype && !('code' in e));
  if (!meant) return null;
  const here = [...HERE, ...places(dirs)].filter((dir) => dir.length > 1);
  const parts = e.message.split(': ');
  const shown = parts.findIndex((part) => here.some((dir) => part.includes(dir)));
  return (shown < 0 ? parts : parts.slice(0, shown)).join(': ') || null;
}
