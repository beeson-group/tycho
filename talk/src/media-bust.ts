import { LOGO_ATTRS } from './editor/tokens.ts';

const PARAM = 'slides-v';

function parts(url: string): { path: string; query: string[]; fragment: string } {
  const hashAt = url.indexOf('#');
  const fragment = hashAt < 0 ? '' : url.slice(hashAt);
  const rest = hashAt < 0 ? url : url.slice(0, hashAt);
  const queryAt = rest.indexOf('?');
  const path = queryAt < 0 ? rest : rest.slice(0, queryAt);
  const query = queryAt < 0 ? [] : rest.slice(queryAt + 1).split('&').filter((p) => p && p.split('=')[0].toLowerCase() !== PARAM);
  return { path, query, fragment };
}

const join = (path: string, query: string[], fragment: string): string => `${path}${query.length ? `?${query.join('&')}` : ''}${fragment}`;

export function stripMediaBust(url: string): string {
  const { path, query, fragment } = parts(url);
  return join(path, query, fragment);
}

export function addMediaBust(url: string, hash: string): string {
  const { path, query, fragment } = parts(url);
  return join(path, [...query, `${PARAM}=${encodeURIComponent(hash)}`], fragment);
}

export const mediaPathOf = (url: string): string => parts(url).path.replace(/^(\.\/)+/, '');

export function bustLogos(before: Record<string, string>, now: Record<string, string>): void {
  for (const name of LOGO_ATTRS) {
    const file = document.body.getAttribute(name);
    const path = mediaPathOf(file ?? '');
    if (file && before[path] !== now[path]) document.body.setAttribute(name, addMediaBust(file, now[path] ?? 'none'));
  }
}
