import type { App } from '../app.ts';
import { dropdown, type Control, type Run } from '../inspector/controls.ts';

const KINDS = ['none', 'fade', 'magic', 'push', 'push-up'].map((t) => `slide.transition.${t}`);

export function transitionRow(app: App, run: Run): Control {
  const now = () => KINDS.find((id) => app.commands.state(id).checked) ?? KINDS[0];
  return dropdown(app, {
    label: 'Transition',
    value: () => app.commands.label(now()),
    items: () => KINDS.map((id) => ({ label: app.commands.label(id), checked: id === now(), run: () => void run(id) })),
    enabled: () => app.commands.enabled(now()),
  });
}
