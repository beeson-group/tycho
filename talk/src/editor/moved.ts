import { follow, movedPath, type Move } from '../references.ts';
import { apply } from '../session/patch.ts';
import { written, type TagEdit } from './tags.ts';
import { decodeAttr, tokenize } from './tokens.ts';

export type Moved = { text(source: string, path?: string): string; path(path: string): string };

const LIVE = 'html, body, head *, script, style, link, .reveal, .reveal :not(mjx-container *)';

type Page = { Beeson?: { remountWidget?(el: Element): void } };

export const movedBy = (moves: readonly Move[]): Moved => ({
  text: (source, path = 'index.html') => apply(source, follow(source, path, moves)),
  path: (path) => movedPath(path, moves) ?? path,
});

function valueOf(el: Element, name: string, value: string, by: Moved): string {
  const tag = `<${el.localName}${el.matches('.tikz') ? ' class="tikz"' : ''} ${written(name, [{ text: value, raw: false }], null)}>`;
  const now = by.text(tag);
  const start = now === tag ? null : tokenize(now)[0];
  return start?.type === 'start' ? decodeAttr(start.attrs.at(-1)!.value!) : value;
}

export function movedEdit(el: Element, edit: TagEdit, by: Moved): TagEdit {
  const each = (values: Record<string, string | null>, name?: string) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v && valueOf(el, name ?? k, v, by)]));
  return { ...edit, ...(edit.attrs && { attrs: each(edit.attrs) }), ...(edit.style && { style: each(edit.style, 'style') }) };
}

export function moveLive(els: Iterable<Element>, by: Moved): Element[] {
  const changed: Element[] = [];
  for (const el of els) {
    const sheet = el.matches('head > link[rel~="stylesheet"]') ? (el.cloneNode() as HTMLLinkElement) : null;
    let any = false;
    for (const { name, value } of [...el.attributes]) {
      const now = valueOf(el, name, value, by);
      if (now === value) continue;
      (sheet ?? el).setAttribute(name, now);
      any = true;
    }
    if (any && sheet) {
      sheet.onload = sheet.onerror = () => el.remove();
      el.after(sheet);
    }
    if (el.matches('script, style')) {
      const now = by.text(`<${el.localName}>${el.textContent}</${el.localName}>`).slice(el.localName.length + 2, -el.localName.length - 3);
      if (now !== el.textContent) el.textContent = now;
    }
    if (any) changed.push(el);
  }
  return changed;
}

export function movePage(moves: readonly Move[]): Element[] {
  const changed = moveLive(document.querySelectorAll(LIVE), movedBy(moves));
  for (const el of changed) if (el.matches('.tikz')) (window as unknown as Page).Beeson?.remountWidget?.(el);
  return changed;
}
