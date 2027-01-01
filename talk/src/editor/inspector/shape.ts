import type { App } from '../app.ts';
import { LINE_TONES } from '../commands/line.ts';
import { CORNERS, FILLS, SHAPE_KINDS, WEIGHTS, kindOf, selectedShapes } from '../commands/shape.ts';
import { dropdown, row, section, segmented, swatches, type Control, type Run } from './controls.ts';

function kindRow(app: App, run: Run): Control {
  const now = () => {
    const kinds = new Set(selectedShapes(app).map(kindOf));
    return kinds.size === 1 ? [...kinds][0] : null;
  };
  return dropdown(app, {
    label: 'Shape',
    value: () => SHAPE_KINDS.find(([k]) => k === now())?.[1] ?? 'Mixed',
    items: () => SHAPE_KINDS.map(([kind, label]) => ({ label, checked: now() === kind, run: () => void run(`shape.kind.${kind}`) })),
    enabled: () => selectedShapes(app).length > 0,
  });
}

const items = (prefix: string, list: [string, string, string | null][]) => list.map(([id, label]) => ({ command: `shape.${prefix}.${id}`, text: label, title: label }));

export function shapePane(app: App, run: Run): Control[] {
  return [
    section(null, [kindRow(app, run)]),
    section('Color', [row([swatches(app, run, { label: 'Shape color', tones: LINE_TONES, command: (tone) => `shape.tone.${tone}` })])]),
    section('Fill', [segmented(app, run, items('fill', FILLS), 'Fill')]),
    section('Outline', [segmented(app, run, items('weight', WEIGHTS), 'Outline')]),
    section('Corners', [segmented(app, run, items('corner', CORNERS), 'Corners')]),
  ];
}
