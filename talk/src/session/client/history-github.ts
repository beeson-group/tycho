import type { MenuItem, OpenMenu } from '../../editor/ui/menu.ts';
import type { Client } from './client.ts';
import { make, style } from './dom.ts';
import type { GitCalls } from './history.ts';
import type { GitView } from './history-types.ts';

const CSS = `
.beeson-session-github svg { stroke: none; }
.beeson-session-github { position: relative; flex: none; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--ed-muted); cursor: default; }
.beeson-session-github::after { content: ''; position: absolute; inset: -6px -4px; }
.beeson-session-github:hover { background: var(--ed-hover); }
.beeson-session-github[aria-expanded="true"] { background: var(--ed-pressed); color: var(--ed-text); }
.beeson-session-github:focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-edit-menu.beeson-session-github-menu > .note:first-child { padding: 4px 8px 4px 26px; color: var(--ed-text); font-size: 13px; font-weight: 600; overflow-wrap: anywhere; }
dialog.beeson-session-connect input { display: block; box-sizing: border-box; width: 100%; height: 34px; margin: 0; padding: 0 10px; border: 1px solid var(--ed-control-line); border-radius: 6px; background: var(--ed-control); color: var(--ed-text); font: 16px/1.3 var(--ed-font); }
@media (pointer: fine) { dialog.beeson-session-connect input { font-size: 13px; } }
dialog.beeson-session-connect .repositories { box-sizing: border-box; height: 172px; margin: 10px 0 14px; overflow: auto; overscroll-behavior: contain; border: 1px solid var(--ed-line); border-radius: 7px; background: var(--ed-panel); }
dialog.beeson-session-connect .repositories > [role="option"] { display: flex; align-items: center; gap: 12px; box-sizing: border-box; height: 34px; padding: 0 12px; border-bottom: 1px solid var(--ed-line); cursor: default; }
dialog.beeson-session-connect .repositories > [aria-selected="true"] { background: var(--ed-pressed); }
dialog.beeson-session-connect .repositories .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
dialog.beeson-session-connect .repositories .time { flex: none; color: var(--ed-muted); font-variant-numeric: tabular-nums; }
dialog.beeson-session-connect .repositories input { height: 26px; margin: 0 -6px; padding: 0 6px; }
dialog.beeson-session-connect .repositories p { margin: 10px 12px; color: var(--ed-muted); }
dialog.beeson-session-connect .row button.new { min-width: 0; margin-right: auto; padding: 4px 0; border: 0; background: transparent; box-shadow: none; color: var(--ed-muted); }
dialog.beeson-session-connect .row button.new:hover { color: var(--ed-text); filter: none; }
`;

const MINUTES = [0, 5, 15, 30, 60];
const every = (minutes: number) => (minutes ? (minutes === 60 ? 'Every hour' : `Every ${minutes} min`) : 'No backups');
const NOT_OWNER = 'owner permission required to link a repository';
const TITLE = 'Connect to GitHub';
const SLUG = /^[\w.-]+\/[\w.-]+$/;
const DAY = 86_400_000;

export function agoOf(t: number, now = Date.now()): string {
  const past = now - t;
  if (!Number.isFinite(t)) return '';
  const say = (n: number, unit: Intl.RelativeTimeFormatUnit) => new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(-n, unit);
  if (past < 3_600_000) return say(Math.max(1, Math.floor(past / 60_000)), 'minute');
  if (past < DAY) return say(Math.floor(past / 3_600_000), 'hour');
  if (past < 7 * DAY) return say(Math.floor(past / DAY), 'day');
  if (past < 30 * DAY) return say(Math.floor(past / (7 * DAY)), 'week');
  const d = new Date(t);
  return d.toLocaleDateString('en', { month: 'short', day: 'numeric', ...(d.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' }) });
}

export const nameFor = (title: string): string => title.normalize('NFKD').replace(/[^\w\s.-]/g, '').trim().replace(/[\s_]+/g, '-').toLowerCase().slice(0, 80);

type Repository = { repo: string; time: number };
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

  const change = (label: string, args: object) => async () => {
    try {
      await git('connect', args);
    } catch (e) {
      fail(label, e);
    }
    await reload();
  };

  async function disconnect(): Promise<void> {
    const d = client.shell.dialog({
      title: 'Disconnect',
      text: 'Unlink this talk from its GitHub repository?',
      buttons: [
        { label: 'Cancel', value: 'cancel' },
        { label: 'Disconnect', value: 'disconnect', primary: true },
      ],
    });
    const value = await d.open('disconnect');
    d.el.remove();
    if (value !== 'disconnect') return;
    try {
      await git('disconnect');
    } catch (e) {
      fail('Disconnect', e);
    }
    await reload();
  }

  function items(v: GitView): MenuItem[] {
    const { repo, linkedBranch: branch, autoBackupMinutes } = v;
    const off = !v.canManage;
    const names = [...new Set([branch, ...(branches?.repo === repo ? branches.names : [])])];
    const minutes = MINUTES.includes(autoBackupMinutes) ? MINUTES : [...MINUTES, autoBackupMinutes];
    return [
      { note: repo },
      { rule: true },
      { label: 'Open on GitHub', disabled: !v.url, run: () => window.open(v.url!, '_blank', 'noopener') },
      { label: 'Branch', value: branch, items: names.map((name) => ({ label: name, checked: name === branch, disabled: off, run: change('Branch', { repo, branch: name, autoBackupMinutes }) })) },
      { label: 'Auto-Backup', value: every(autoBackupMinutes), items: minutes.map((n) => ({ label: every(n), checked: n === autoBackupMinutes, disabled: off, run: change('Auto-Backup', { repo, branch, autoBackupMinutes: n }) })) },
      { label: 'Change Repository…', disabled: off, run: () => void connect() },
      { rule: true },
      { label: 'Disconnect', disabled: off, run: () => void disconnect() },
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
    if (!v.linked) return void connect();
    if (branches?.repo !== v.repo)
      git<{ branches: string[] }>('branches').then(
        (a) => {
          branches = { repo: v.repo, names: a.branches };
          if (menu && !document.querySelector('.beeson-edit-menu ~ .beeson-edit-menu')) {
            menu.close();
            open(view() ?? v, false);
          }
        },
        () => {},
      );
    open(v, ev.detail === 0);
  });

  async function connect(): Promise<void> {
    const v = view();
    if (!v) return;
    if (!v.canManage) return fail(TITLE, new Error(NOT_OWNER));
    const search = make('input');
    search.type = 'text';
    search.spellcheck = false;
    search.placeholder = 'Search';
    search.setAttribute('aria-label', 'Search');
    const list = make('div', 'repositories');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Repositories');
    list.tabIndex = 0;
    const body = make('div');
    body.append(search, list);
    let rows: Repository[] = [];
    let error = '';
    let owner = '';
    let picked = v.repo;
    let created: HTMLInputElement | null = null;
    let asked = 0;
    let timer = 0;
    let busy = false;
    const d = client.shell.dialog({
      title: TITLE,
      body,
      className: 'beeson-session-connect',
      buttons: [
        { label: 'Cancel', value: 'cancel' },
        { label: 'Connect', value: 'connect', primary: true },
      ],
      stay: ['connect'],
      onButton: (value) => value === 'connect' && void save(),
    });
    const go = d.buttons.get('connect')!;
    const fresh = make('button', 'new', 'New Repository');
    fresh.type = 'button';
    d.row.prepend(fresh);
    const shown = (): Repository[] => {
      const typed = search.value.trim();
      return SLUG.test(typed) && !rows.some((r) => r.repo === typed) ? [{ repo: typed, time: NaN }, ...rows] : rows;
    };
    const render = () => {
      const all = shown();
      if (!created && !all.some((r) => r.repo === picked)) picked = all[0]?.repo ?? '';
      const nodes: HTMLElement[] = all.map((r) => {
        const row = make('div');
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(!created && r.repo === picked));
        row.append(make('span', 'name', owner && r.repo.startsWith(`${owner}/`) ? r.repo.slice(owner.length + 1) : r.repo), make('span', 'time', agoOf(r.time)));
        row.addEventListener('click', () => {
          created = null;
          picked = r.repo;
          render();
        });
        return row;
      });
      if (created) {
        const row = make('div');
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', 'true');
        row.append(created);
        nodes.unshift(row);
      } else if (error) nodes.unshift(make('p', '', error));
      list.replaceChildren(...nodes);
      go.disabled = busy || !(created ? created.value.trim() : picked);
    };
    const load = async () => {
      const id = ++asked;
      try {
        const a = await git<{ owner: string; repositories: Repository[] }>('repositories', { query: search.value.trim() });
        if (id !== asked) return;
        ({ owner } = a);
        rows = a.repositories;
        error = '';
        search.placeholder = `Search in ${owner}`;
      } catch (e) {
        if (id !== asked) return;
        rows = [];
        error = e instanceof Error ? e.message : String(e);
      }
      render();
      if (created) created.focus();
    };
    const save = async () => {
      if (busy) return;
      busy = true;
      go.disabled = true;
      try {
        const repo = created ? (await git<{ repo: string }>('create', { name: created.value.trim() })).repo : picked;
        if (created) {
          created = null;
          picked = repo;
          rows = [{ repo, time: Date.now() }, ...rows];
        }
        await git('connect', { repo, branch: repo === v.repo ? v.linkedBranch : 'main', autoBackupMinutes: v.linked ? v.autoBackupMinutes : undefined });
        d.close('connect');
      } catch (e) {
        fail(TITLE, e);
      } finally {
        busy = false;
        render();
      }
    };
    search.addEventListener('input', () => {
      created = null;
      render();
      clearTimeout(timer);
      timer = window.setTimeout(() => void load(), 250);
    });
    body.addEventListener('keydown', (ev) => {
      const step = { ArrowDown: 1, ArrowUp: -1 }[ev.key];
      if (!step || created) return;
      ev.preventDefault();
      const all = shown();
      const next = all[Math.max(0, Math.min(all.length - 1, all.findIndex((r) => r.repo === picked) + step))];
      if (next) picked = next.repo;
      render();
      list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    });
    fresh.addEventListener('click', () => {
      const input = make('input');
      input.type = 'text';
      input.spellcheck = false;
      input.value = nameFor(v.title ?? '');
      input.setAttribute('aria-label', 'New Repository');
      input.addEventListener('input', () => (go.disabled = busy || !input.value.trim()));
      created = input;
      render();
      list.scrollTop = 0;
      input.focus();
      input.select();
    });
    render();
    void load();
    const value = d.open();
    search.focus();
    await value;
    clearTimeout(timer);
    asked++;
    d.el.remove();
    await reload();
  }
}
