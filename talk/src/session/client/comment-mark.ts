import type { Client } from './client.ts';
import { make, style } from './dom.ts';

const MOST = 99;

const CSS = `
.beeson-comment-mark { position: relative; flex: none; display: block; width: 22px; height: 22px; margin: -1px; color: var(--ed-text); }
[role="tab"] > .beeson-comment-mark:not(.unread) { color: inherit; }
.beeson-comment-mark svg { display: block; width: 100%; height: 100%; overflow: visible; }
.beeson-comment-mark.counted .lines { display: none; }
.beeson-comment-mark:is(.pin, .unread) .bubble { fill: var(--ed-panel); }
.beeson-comment-mark.unread .bubble { fill: currentColor; }
.beeson-comment-mark.unread .lines { stroke: var(--ed-panel); }
.beeson-comment-mark .halo { stroke: var(--ed-panel); stroke-width: 4.5; }
.beeson-comment-mark:not(.pin) .halo { display: none; }
.beeson-comment-mark .count { position: absolute; inset: 0 0 7% 0; display: grid; place-items: center; font: 600 10px/1 var(--ed-font); font-variant-numeric: tabular-nums; letter-spacing: -0.02em; }
.beeson-comment-mark.unread .count { color: var(--ed-panel); }
.beeson-comment-mark .count:empty { display: none; }
`;

export type CommentMark = { readonly el: HTMLElement; set(count: number, unread: boolean): void };

export function commentMark(client: Client, pin = false): CommentMark {
  style('comment-mark', CSS);
  const el = make('span', pin ? 'beeson-comment-mark pin' : 'beeson-comment-mark');
  const svg = client.shell.icon('comment');
  const [bubble, lines] = svg.querySelectorAll('path');
  const halo = bubble.cloneNode() as SVGPathElement;
  halo.setAttribute('class', 'halo');
  bubble.setAttribute('class', 'bubble');
  lines.setAttribute('class', 'lines');
  bubble.before(halo);
  const number = make('span', 'count');
  el.append(svg, number);
  return {
    el,
    set(count, unread) {
      const text = count ? String(Math.min(count, MOST)) : '';
      if (number.textContent !== text) number.textContent = text;
      el.classList.toggle('counted', !!count);
      el.classList.toggle('unread', unread);
    },
  };
}
