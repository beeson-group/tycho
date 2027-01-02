import type { App } from '../app.ts';
import { COMMON, PLAIN, codeAt, hljsOf, languageOf, languages, nameOf, stepsOf } from '../commands/code.ts';
import type { MenuItem } from '../ui/menu.ts';
import { checkbox, dropdown, kept, rows, textField, type Control, type Run } from './controls.ts';

function languageRow(app: App, run: Run, code: () => Element | null): Control {
  const now = () => {
    const c = code();
    return c ? languageOf(app, c) : null;
  };
  const items = (): MenuItem[] => {
    const c = code();
    const value = now();
    const pick = (language: string | null): MenuItem => ({ label: nameOf(language), checked: value === language, run: () => void run('code.language', { el: c, language }) });
    const known = new Set(languages().map(([n]) => n));
    const common = COMMON.filter(([n]) => known.has(n)).map(([n]) => pick(n));
    const list: MenuItem[] = [pick(null), pick(PLAIN), { rule: true }, ...common];
    if (hljsOf()) list.push({ rule: true }, { label: 'All Languages', items: () => languages().map(([n]) => pick(n)) });
    if (value && value !== PLAIN && !COMMON.some(([n]) => n === value)) list.splice(3, 0, pick(value), { rule: true });
    return list;
  };
  return dropdown(app, {
    label: 'Language',
    value: () => nameOf(now()),
    items,
    enabled: () => !!code(),
    warning: () => (hljsOf() ? '' : 'theme/vendor/reveal/highlight.js is not loaded in the talk, so its code cannot be colored.'),
  });
}

export function codePane(app: App, run: Run): Control[] {
  const built = codeAt(app);
  const code = () => (built?.isConnected ? built : codeAt(app));
  const field = textField(app, {
    label: 'Line Steps',
    name: 'line-steps',
    placeholder: 'e.g. 1-2|3|4-5',
    value: () => {
      const c = code();
      return c ? stepsOf(app, c).groups.join('|') : null;
    },
    enabled: () => !!code(),
    commit: (text) => run('code.lines', { el: code(), value: text }),
  });
  return [
    rows([
      languageRow(app, run, code),
      checkbox(app, run, 'code.small', 'Small'),
      field,
      kept(checkbox(app, run, 'code.numbers', 'Line Numbers'), () => app.commands.applies('code.numbers')),
    ]),
  ];
}
