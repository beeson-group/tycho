import type { App } from '../app.ts';
import { targetOf } from '../commands/table.ts';
import { MOST, boxOf, columnName, columnsOf, placeOf } from '../table.ts';
import { button, checkbox, note, numberField, row, section, segmented, type Control, type Run } from './controls.ts';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function tablePane(app: App, run: Run): Control[] {
  const size = () => {
    const t = targetOf(app);
    if (!t) return '';
    const b = t.box;
    const own = t.cell ? boxOf(placeOf(t.cell)!) : null;
    const name = (r: number, c: number) => `${columnName(c)}${r + 1}`;
    const one = !!b && !!own && JSON.stringify(b) === JSON.stringify(own);
    const where = !b ? '' : one ? `, cell ${name(b.r0, b.c0)}` : `, cells ${name(b.r0, b.c0)}:${name(b.r1, b.c1)}`;
    return `${plural(t.table.rows.length, 'row')}, ${plural(columnsOf(t.table), 'column')}${where}`;
  };
  const count = (label: string, kind: 'rows' | 'columns') => numberField(app, {
    label,
    unit: '',
    min: 1,
    max: MOST[kind],
    value: () => {
      const t = targetOf(app);
      return t ? (kind === 'rows' ? t.table.rows.length : columnsOf(t.table)) : null;
    },
    enabled: () => !!targetOf(app),
    commit: (n) => run(`table.${kind}`, { count: n }),
  });
  return [
    section(null, [row([count('Rows', 'rows'), count('Columns', 'columns')]), note(size)]),
    section('Cells', [row([
      button(app, run, { command: 'table.merge', text: 'Merge' }),
      button(app, run, { command: 'table.unmerge', text: 'Unmerge' }),
    ])]),
    section('Header', [checkbox(app, run, 'table.header', 'Header Row')]),
    section('Rows', [
      row([segmented(app, run, [
        { command: 'table.rowAbove', text: 'Above', title: 'Add Row Above' },
        { command: 'table.rowBelow', text: 'Below', title: 'Add Row Below' },
      ], 'Add Row')], 'Add'),
      row([button(app, run, { command: 'table.deleteRow', text: 'Delete Row' })]),
    ]),
    section('Columns', [
      row([segmented(app, run, [
        { command: 'table.columnBefore', text: 'Before', title: 'Add Column Before' },
        { command: 'table.columnAfter', text: 'After', title: 'Add Column After' },
      ], 'Add Column')], 'Add'),
      row([button(app, run, { command: 'table.deleteColumn', text: 'Delete Column' })]),
    ]),
    section(null, [row([button(app, run, { command: 'table.delete', text: 'Delete Table' })])]),
  ];
}
