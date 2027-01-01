import { drawingName } from '../commands/backdrop.ts';
import { SHAPE_KINDS, kindOf } from '../commands/shape.ts';
import { CONTAINER, LINE, hasText } from './hit.ts';

const NAME_MAX = 34;

function wordsOf(el: Element): string {
  const copy = el.cloneNode(true) as Element;
  for (const m of copy.querySelectorAll('mjx-container, [data-generated], .beeson-handle')) m.remove();
  const text = (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= NAME_MAX) return text;
  const cut = text.slice(0, NAME_MAX + 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > NAME_MAX / 2 ? cut.slice(0, space) : cut.slice(0, NAME_MAX)).replace(/[\s,;:.]+$/, '')}…`;
}

export function nameOf(el: Element): string {
  const named = (kind: string, words: string) => (words ? `${kind}: ${words}` : kind);
  if (el.matches(LINE)) {
    const line = el.querySelector(':scope > line, :scope > path');
    return line?.hasAttribute('marker-end') || line?.hasAttribute('marker-start') ? 'Arrow' : 'Line';
  }
  if (el.matches('.shape')) return named(SHAPE_KINDS.find(([k]) => k === kindOf(el))![1], wordsOf(el));
  if (el.matches('div.math')) return 'Formula';
  if (el.matches('table')) return 'Table';
  if (el.matches('pre')) return 'Code';
  if (el.matches('img')) return 'Image';
  if (el.matches('video')) return 'Video';
  if (el.matches('.qr')) return 'QR Code';
  if (el.matches('tycho-viewer')) return 'Scene';
  if (el.matches('.backdrop')) return named('Backdrop', drawingName(el));
  if (el.matches('.tikz')) return named('TikZ Figure', el.getAttribute('data-figure') ?? '');
  if (el.matches(CONTAINER)) {
    const caption = el.querySelector(':scope > figcaption, :scope > .caption');
    const words = caption ? wordsOf(caption) : '';
    if (el.matches('.plot') || el.querySelector('.plot')) return named('Plot', words);
    if (el.querySelector('tycho-viewer')) return named('Scene', words);
    if (el.querySelector('video')) return named('Video', words);
    if (el.querySelector('.qr')) return named('QR Code', words);
    return named('Figure', words);
  }
  return named('Text', hasText(el) || el.textContent?.trim() ? wordsOf(el) : '');
}
