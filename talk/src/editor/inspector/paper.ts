import { inInches, LONGEST, paperOf, PAPERS, paperText, SHORTEST, type Paper } from '../../paper.ts';
import type { App } from '../app.ts';
import type { Command } from '../commands.ts';
import { isPoster } from '../poster.ts';
import { choice, numberField, shownWhen, type Control } from './controls.ts';

let custom = false;

const now = (): string => {
  const paper = paperOf(document.body);
  return paper ? paperText(paper) : '';
};
const isCustom = () => custom || !PAPERS.some(({ paper }) => paper === now());
const change = (app: App, paper: string) => app.doc.setTag(document.body, { attrs: { 'data-paper': paper } }, 'poster.size');

const sizes = PAPERS.map(({ name, paper }, i) => ({ id: `poster.size.${i + 1}`, name, paper }));

export function commands(): Command[] {
  const shared = { undo: 'Size', enabled: (app: App) => isPoster() && !!app.source?.body && !!app.pairing?.root };
  return [
    ...sizes.map(({ id, name, paper }): Command => ({
      ...shared,
      id,
      label: name,
      undoable: true,
      checked: () => !isCustom() && paper === now(),
      run: (app) => {
        custom = false;
        if (paper !== now()) change(app, paper);
      },
    })),
    {
      ...shared,
      id: 'poster.size.custom',
      label: 'Custom…',
      checked: isCustom,
      run: (app) => {
        custom = true;
        app.invalidate('structure');
      },
    },
    { ...shared, id: 'poster.size.set', label: 'Size', undoable: true, run: (app, arg) => change(app, paperText(arg as Paper)) },
  ];
}

export function sizeRows(app: App): Control[] {
  const side = (label: string, key: 'width' | 'height') => shownWhen(numberField(app, {
    label,
    unit: 'in',
    min: SHORTEST,
    max: LONGEST,
    step: 0.01,
    value: () => inInches(paperOf(document.body)!)[key],
    enabled: () => app.commands.enabled('poster.size.set'),
    commit: (value) => app.commands.run('poster.size.set', { ...inInches(paperOf(document.body)!), [key]: value, unit: 'in' }),
  }), isCustom);
  return [choice(app, 'Size', [...sizes.map(({ id }) => ({ command: id })), { command: 'poster.size.custom' }]), side('Width', 'width'), side('Height', 'height')];
}
