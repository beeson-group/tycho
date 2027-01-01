import type { App } from '../app.ts';
import { row, type Control, type Run } from '../inspector/controls.ts';
import { injectStyle } from '../ui/dom.ts';
import { chromeSelect } from '../ui/menu.ts';

const CSS = '.beeson-edit-inspector .ed-transition { flex: 1; justify-content: space-between; }';

const KINDS = ['none', 'fade', 'magic', 'push'].map((t) => `slide.transition.${t}`);

export function transitionRow(app: App, run: Run): Control {
  injectStyle('transition-row', CSS);
  const now = () => KINDS.find((id) => app.commands.state(id).checked) ?? KINDS[0];
  const b = chromeSelect(app, {
    label: 'Transition',
    choices: () => KINDS.map((id) => ({ value: id, label: app.commands.label(id) })),
    value: now,
    onChange: (id) => void run(id),
  }) as HTMLButtonElement & { refresh(): void };
  b.classList.add('ed-transition');
  const sync = () => {
    b.disabled = !app.commands.enabled(now());
    b.refresh();
  };
  sync();
  return row([{ el: b, sync }], 'Transition');
}
