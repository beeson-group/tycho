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

let renewals = 0;
export const renewal = (hash: string): string => `${hash}-${++renewals}`;

export function bustMedia(root: ParentNode, renewed: ReadonlyMap<string, string>, takes: (el: Element, path: string) => boolean = () => true): void {
  for (const el of [document.body, ...root.querySelectorAll('img, video, source')]) {
    for (const attr of el === document.body ? LOGO_ATTRS : ['src', 'poster', 'data-defer-src', 'data-defer-poster']) {
      const value = el.getAttribute(attr);
      if (!value || /^(blob|data):/.test(value)) continue;
      const path = mediaPathOf(value);
      const version = renewed.get(path);
      const next = version && addMediaBust(value, version);
      if (!next || next === value || !takes(el, path)) continue;
      el.setAttribute(attr, next);
      if (el.localName === 'source' && el.parentElement instanceof HTMLVideoElement) el.parentElement.load();
      else if (el instanceof HTMLVideoElement) el.load();
    }
  }
}

export function bustLogos(before: Record<string, string>, now: Record<string, string>): void {
  for (const name of LOGO_ATTRS) {
    const file = document.body.getAttribute(name);
    const path = mediaPathOf(file ?? '');
    if (file && before[path] !== now[path]) document.body.setAttribute(name, addMediaBust(file, now[path] ?? 'none'));
  }
}
