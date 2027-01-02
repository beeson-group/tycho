import type { App } from '../app.ts';
import { CORNERS, FILLS, SHAPE_KINDS, WEIGHTS } from '../commands/shape.ts';
import { icon } from '../ui/icons.ts';
import { choice, kept, rows, swatches, type Control, type Run } from './controls.ts';
import { lineGlyph } from './line.ts';

export function shapePane(app: App, run: Run): Control[] {
  const corners = CORNERS.map(([id]) => ({ command: `shape.corner.${id}`, picture: () => icon(`corner-${id}`) }));
  return [
    rows([
      choice(app, 'Shape', SHAPE_KINDS.map(([kind]) => ({ command: `shape.kind.${kind}`, picture: () => icon(`shape:${kind}`) })), { columns: 3 }),
      swatches(app, run, { label: 'Shape color', command: (tone) => `shape.tone.${tone}` }),
      choice(app, 'Fill', FILLS.map(([id]) => ({ command: `shape.fill.${id}` }))),
      choice(app, 'Outline', WEIGHTS.map(([id]) => ({ command: `shape.weight.${id}`, picture: id === 'none' ? undefined : () => lineGlyph('none', 'M3 6h22', Number(id) / 2 + 0.5) }))),
      kept(choice(app, 'Corners', corners), () => corners.some((c) => app.commands.applies(c.command))),
    ]),
  ];
}
