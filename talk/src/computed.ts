import { themeFile } from './files.ts';

type Page = { beesonComputed?: Map<string, unknown> };

const own = ((globalThis as Page).beesonComputed ??= new Map());

function around(): Page['beesonComputed'] {
  try {
    return (globalThis as { parent?: Page }).parent?.beesonComputed;
  } catch {
    return undefined;
  }
}

export function computed<T>(name: string, compute: () => T): T {
  const key = `${name} of ${themeFile('beeson.js')}`;
  if (!own.has(key)) own.set(key, around()?.get(key) ?? compute());
  return own.get(key) as T;
}
