import type { App } from '../app.ts';
import { targetOf } from '../commands/table.ts';
import { MOST, columnsOf } from '../table.ts';
import { checkbox, numberField, rows, type Control, type Run } from './controls.ts';

export function tablePane(app: App, run: Run): Control[] {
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
  return [rows([count('Rows', 'rows'), count('Columns', 'columns'), checkbox(app, run, 'table.header', 'Header Row')])];
}
