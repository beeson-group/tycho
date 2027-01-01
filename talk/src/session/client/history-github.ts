import type { MenuItem, OpenMenu } from '../../editor/ui/menu.ts';
import type { Client } from './client.ts';
import { make, style } from './dom.ts';
import type { GitCalls } from './history.ts';
import type { GitView } from './history-types.ts';

const CSS = `
.beeson-session-github svg { stroke: none; }
.beeson-edit-menu.beeson-session-github-menu > .note:first-child { padding: 4px 8px 4px 26px; color: var(--ed-text); font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
`;

const MINUTES = [0, 5, 15, 30, 60];
const every = (minutes: number) => (minutes ? (minutes === 60 ? 'Every hour' : `Every ${minutes} min`) : 'No backups');
type Options = { client: Client; git: GitCalls; title: HTMLElement; view(): GitView | null; reload(): Promise<void>; fail(title: string, e: unknown): void };

export function installGithub({ client, git, title, view, reload, fail }: Options): void {
  style('github', CSS);
  const button = make('button', 'beeson-session-github');
  button.type = 'button';
  button.title = 'GitHub';
  button.setAttribute('aria-label', 'GitHub');
  button.append(client.shell.icon('github', 18));
  title.append(button);
  let menu: OpenMenu | null = null;
  let branches: { repo: string; names: string[] } | null = null;

  const ask = (label: string, op: string, args?: object) => async () => {
    try {
      await git(op, args);
    } catch (e) {
      fail(label, e);
    }
    await reload();
  };
  const choose = ask('Connect to GitHub', 'choose');

  function items(v: GitView): MenuItem[] {
    const { repo, linkedBranch: branch, autoBackupMinutes } = v;
    const off = !v.canManage;
    const names = [...new Set([branch, ...(branches?.repo === repo ? branches.names : [])])];
    const minutes = MINUTES.includes(autoBackupMinutes) ? MINUTES : [...MINUTES, autoBackupMinutes];
    return [
      { note: repo },
      { rule: true },
      { label: 'Open on GitHub', disabled: !v.url, run: () => window.open(v.url!, '_blank', 'noopener') },
      { label: 'Branch', value: branch, items: names.map((name) => ({ label: name, checked: name === branch, disabled: off, run: ask('Branch', 'connect', { repo, branch: name, autoBackupMinutes }) })) },
      { label: 'Auto-Backup', value: every(autoBackupMinutes), items: minutes.map((n) => ({ label: every(n), checked: n === autoBackupMinutes, disabled: off, run: ask('Auto-Backup', 'connect', { repo, branch, autoBackupMinutes: n }) })) },
      { label: 'Change Repository…', disabled: off, run: () => void choose() },
      { label: 'Disconnect', danger: true, disabled: off, run: ask('Disconnect', 'disconnect') },
    ];
  }

  function open(v: GitView, keyboard: boolean): void {
    const m = client.shell.menu(items(v), {
      anchor: button.getBoundingClientRect(),
      placement: 'below',
      owner: button,
      keyboard,
      label: 'GitHub',
      className: 'beeson-session-github-menu',
      onClose: () => {
        if (menu === m) menu = null;
        button.setAttribute('aria-expanded', 'false');
      },
    });
    menu = m;
    button.setAttribute('aria-expanded', 'true');
  }

  button.addEventListener('click', async (ev) => {
    if (menu) return menu.close();
    if (!view()) await reload();
    const v = view();
    if (!v) return;
    if (!v.linked) return void choose();
    if (branches?.repo !== v.repo)
      git<{ branches: string[] }>('branches').then(
        (a) => {
          branches = { repo: v.repo, names: a.branches };
          if (menu && !document.querySelector('.beeson-edit-menu ~ .beeson-edit-menu, .beeson-edit-menu .twice')) {
            menu.close();
            open(view() ?? v, false);
          }
        },
        () => {},
      );
    open(v, ev.detail === 0);
  });
}
