import type { App } from '../app.ts';
import { HEADS, KINDS, WEIGHTS } from '../commands/line.ts';
import { checkbox, choice, rows, swatches, type Control, type Run } from './controls.ts';

const SVG = 'http://www.w3.org/2000/svg';

export function lineGlyph(heads: string, line = 'M3 6h22', width = 1.5): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 28 12');
  svg.setAttribute('width', '28');
  svg.setAttribute('height', '12');
  svg.setAttribute('aria-hidden', 'true');
  const d = [line];
  if (heads === 'end' || heads === 'both') d.push('M20 2l5 4-5 4');
  if (heads === 'start' || heads === 'both') d.push('M8 2L3 6l5 4');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', d.join(''));
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', String(width));
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

const KIND_PATHS: Record<string, string> = { straight: 'M3 9L25 3', curve: 'M3 10Q14-4 25 10', elbow: 'M3 10H14V2H25' };

export const linePane = (app: App, run: Run): Control[] => [
  rows([
    choice(app, 'Line', KINDS.map(([kind]) => ({ command: `line.kind.${kind}`, picture: () => lineGlyph('none', KIND_PATHS[kind]) }))),
    choice(app, 'Arrowheads', HEADS.map(([heads]) => ({ command: `line.heads.${heads}`, picture: () => lineGlyph(heads) }))),
    swatches(app, run, { label: 'Line color', command: (tone) => `line.tone.${tone}` }),
    choice(app, 'Weight', WEIGHTS.map((w) => ({ command: `line.weight.${w}` }))),
    checkbox(app, run, 'line.dashed', 'Dashed'),
  ]),
];
