import { make, style } from './dom.ts';

export type GitChange = { path: string; status: string };
export type GitCommit = { hash: string; subject: string; authorName: string; date: string };
export type GitView = {
  branch: string;
  changes: GitChange[];
  clean: boolean;
  ahead: number;
  behind: number;
  fetchError: string | null;
  repo: string;
  linkedBranch: string;
  autoBackupMinutes: number;
  linked: boolean;
  commits: GitCommit[];
  canEdit: boolean;
  canManage: boolean;
};
export type GitOutcome = { text: string | null; conflict?: string | null; committed?: boolean };
export type GitHost = {
  call<T>(op: string, args?: object): Promise<T>;
  relayout(): void;
  back(): HTMLElement | null;
};
export type GitEntry = { install(host: GitHost): { open(): void } };

const NOTE_MS = 4000;

const CSS = `
html.beeson-editor.beeson-git { --ed-insp-col: 288px; }
html.beeson-editor.beeson-git body > .beeson-edit-inspector, html.beeson-history body > .beeson-session-git { display: none; }
html.beeson-editor body > .beeson-session-git { grid-area: insp; position: relative; z-index: 50; display: flex; flex-direction: column; gap: 8px; min-width: 0; min-height: 0; overflow: auto; overscroll-behavior: contain; box-sizing: border-box; padding: 0 14px 14px; background: var(--ed-panel); border-left: 1px solid var(--ed-line); color: var(--ed-text); font: 12px/1.4 var(--ed-font); }
html.beeson-editor body > .beeson-session-git[hidden] { display: none; }
@media (max-width: 855.98px) {
  html.beeson-editor.beeson-git { --ed-nav-col: 0px; }
  html.beeson-editor.beeson-git body > :is(.beeson-edit-nav, .beeson-edit-nav-edge) { display: none; }
}
@media (max-width: 599.98px) {
  html.beeson-editor.beeson-git { --ed-insp-col: 0px; }
  html.beeson-editor body > .beeson-session-git { position: fixed; left: 0; right: 0; bottom: 28px; height: 55vh; height: 55dvh; z-index: 70; border-left: 0; border-top: 1px solid var(--ed-line); box-shadow: 0 -8px 24px rgba(0, 0, 0, 0.18); }
}
.beeson-session-git .head { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 8px; margin: 0 -14px; padding: 8px 8px 4px 14px; background: var(--ed-panel); }
.beeson-session-git h2 { flex: 1; min-width: 0; margin: 0; font: 600 13px/1.3 var(--ed-font); }
.beeson-session-git h3 { margin: 8px 0 0; color: var(--ed-muted); font: 600 11px/1.3 var(--ed-font); }
.beeson-session-git p { margin: 0; overflow-wrap: anywhere; }
.beeson-session-git .error { color: var(--ed-error); }
.beeson-session-git .muted, .beeson-session-git .sub { color: var(--ed-muted); }
.beeson-session-git .mono, .beeson-session-git pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.beeson-session-git .acts { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.beeson-session-git .act { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; max-width: 100%; }
.beeson-session-git button, .beeson-session-git input, .beeson-session-git select { box-sizing: border-box; min-height: 32px; border: 1px solid var(--ed-control-line); border-radius: 6px; background: var(--ed-control); color: var(--ed-text); font: inherit; }
.beeson-session-git button { padding: 0 10px; white-space: nowrap; }
.beeson-session-git button.primary { border-color: transparent; background: var(--ed-ink); color: var(--ed-on-ink); }
.beeson-session-git button.plain { border-color: transparent; background: transparent; }
.beeson-session-git button:not(:disabled):hover { background: var(--ed-hover); }
.beeson-session-git button.primary:not(:disabled):hover { background: var(--ed-ink); opacity: 0.9; }
.beeson-session-git button:disabled { color: var(--ed-faint); }
.beeson-session-git button[aria-busy="true"] { cursor: progress; }
.beeson-session-git button[aria-busy="true"]::before { content: ''; display: inline-block; width: 9px; height: 9px; margin-right: 6px; vertical-align: -1px; border: 1.5px solid currentColor; border-right-color: transparent; border-radius: 50%; animation: beeson-git-spin 0.8s linear infinite; }
@keyframes beeson-git-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .beeson-session-git button[aria-busy="true"]::before { animation: none; border-right-color: currentColor; opacity: 0.5; } }
.beeson-session-git :is(button, input, select):focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -1px; }
.beeson-session-git input, .beeson-session-git select { width: 100%; padding: 0 8px; font-size: 16px; }
@media (pointer: fine) { .beeson-session-git input, .beeson-session-git select { font-size: 12px; } }
.beeson-session-git .result { color: var(--ed-muted); overflow-wrap: anywhere; }
.beeson-session-git .result.error { color: var(--ed-error); }
.beeson-session-git .result[hidden] { display: none; }
.beeson-session-git .list { display: flex; flex-direction: column; margin: 0; padding: 0; list-style: none; }
.beeson-session-git .list li { display: flex; gap: 8px; justify-content: space-between; padding: 4px 0; border-top: 1px solid var(--ed-line); overflow-wrap: anywhere; }
.beeson-session-git .list li:first-child { border-top: 0; }
.beeson-session-git .commits li { flex-direction: column; gap: 0; }
.beeson-session-git pre { margin: 0; max-height: 40vh; overflow: auto; padding: 8px; border-radius: 6px; background: var(--ed-hover); font-size: 11px; white-space: pre; }
.beeson-session-git pre[hidden] { display: none; }
.beeson-session-git .link { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.beeson-session-git .link > :first-child { grid-column: 1 / -1; }
`;

const message = (e: unknown) => (e instanceof Error && e.message ? e.message : 'That did not work');

function button(label: string, className = ''): HTMLButtonElement {
  const b = make('button', className, label);
  b.type = 'button';
  return b;
}

function action(label: string, run: () => Promise<string | null>, className = ''): { el: HTMLElement; button: HTMLButtonElement } {
  const el = make('span', 'act');
  const b = button(label, className);
  const out = make('span', 'result');
  out.hidden = true;
  let timer = 0;
  b.addEventListener('click', () => {
    if (b.getAttribute('aria-busy') || b.disabled) return;
    b.setAttribute('aria-busy', 'true');
    clearTimeout(timer);
    out.hidden = true;
    const show = (text: string, error: boolean) => {
      out.textContent = text;
      out.className = error ? 'result error' : 'result';
      out.setAttribute('role', error ? 'alert' : 'status');
      out.hidden = false;
      if (!error) timer = window.setTimeout(() => (out.hidden = true), NOTE_MS);
    };
    run().then(
      (text) => text && show(text, false),
      (e: unknown) => show(message(e), true),
    ).finally(() => b.removeAttribute('aria-busy'));
  });
  el.append(b, out);
  return { el, button: b };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function statusLine(v: GitView): string {
  const parts = [`On ${v.branch}`];
  if (v.changes.length) parts.push(`${plural(v.changes.length, 'changed file')}`);
  else if (v.clean) parts.push('nothing to commit');
  if (v.ahead > 0) parts.push(`${v.ahead} to push`);
  if (v.behind > 0) parts.push(`${v.behind} to pull`);
  return `${parts.join(', ')}.`;
}

function install(host: GitHost): { open(): void } {
  style('git', CSS);
  const html = document.documentElement;
  const pane = make('section', 'beeson-session-git');
  pane.setAttribute('aria-label', 'Git and GitHub');
  pane.tabIndex = -1;
  pane.hidden = true;
  const head = make('div', 'head');
  const close = button('Close');
  head.append(make('h2', '', 'Git and GitHub'), close);
  const status = make('p', 'status muted', 'Loading…');
  const fetchError = make('p', 'error');
  const conflict = make('p', 'error');
  fetchError.hidden = conflict.hidden = true;

  const commitBox = make('div', 'acts');
  const messageInput = make('input');
  messageInput.placeholder = 'Commit message';
  messageInput.setAttribute('aria-label', 'Commit message');
  const outcome = (o: GitOutcome) => {
    conflict.textContent = o.conflict ?? '';
    conflict.hidden = !o.conflict;
    void load();
    return o.text;
  };
  const commit = (sync: boolean) => async () => {
    const o = await host.call<GitOutcome>('commit', { message: messageInput.value.trim(), sync });
    if (o.committed) messageInput.value = '';
    return outcome(o);
  };
  const commitAct = action('Commit', commit(false));
  const pull = action('Pull', async () => outcome(await host.call<GitOutcome>('pull')));
  const push = action('Push', async () => outcome(await host.call<GitOutcome>('push')));
  const sync = action('Commit and Sync', commit(true), 'primary');
  const remote = [pull.el, push.el, sync.el];
  commitBox.append(messageInput, commitAct.el, ...remote);

  const changesHead = make('div', 'acts');
  const diff = make('pre');
  diff.hidden = true;
  const diffAct = action('Show diff', async () => {
    if (!diff.hidden) {
      diff.hidden = true;
      diffAct.button.textContent = 'Show diff';
      return null;
    }
    diff.textContent = (await host.call<{ diff: string }>('diff')).diff || 'No working tree changes.';
    diff.hidden = false;
    diffAct.button.textContent = 'Hide diff';
    return null;
  }, 'plain');
  changesHead.append(make('h3', '', 'Changes'), diffAct.el);
  const changes = make('ul', 'list changes');
  const changesBox = make('div');
  changesBox.append(changesHead, changes, diff);

  const link = make('form', 'link');
  const repo = make('input', 'mono');
  repo.placeholder = 'owner/repo';
  repo.setAttribute('aria-label', 'Repository');
  const branch = make('input', 'mono');
  branch.placeholder = 'main';
  branch.setAttribute('aria-label', 'Branch');
  const auto = make('select');
  auto.setAttribute('aria-label', 'Automatic backup');
  const every = (minutes: number) => (minutes ? (minutes === 60 ? 'Every hour' : `Every ${minutes} min`) : 'No backups');
  for (const minutes of [0, 5, 15, 30, 60]) auto.append(new Option(every(minutes), String(minutes)));
  const save = action('Save', async () => outcome(await host.call<GitOutcome>('link', { repo: repo.value.trim(), branch: branch.value.trim() || 'main', autoBackupMinutes: Number(auto.value) })));
  link.addEventListener('submit', (ev) => ev.preventDefault());
  link.append(repo, branch, auto, save.el);
  const linkBox = make('div');
  linkBox.append(make('h3', '', 'GitHub repository'), link);

  const commits = make('ul', 'list commits');
  const foot = make('div', 'acts');
  foot.append(action('Fetch', async () => {
    const v = await load(true);
    return v?.fetchError ? null : v && v.behind ? `${plural(v.behind, 'commit')} to pull` : 'Up to date';
  }, 'plain').el);

  pane.append(head, status, fetchError, conflict, commitBox, changesBox, linkBox, make('h3', '', 'History'), commits, foot);
  for (const el of [commitBox, changesBox, linkBox]) el.hidden = true;
  (document.querySelector('.beeson-edit-inspector') ?? document.body.lastElementChild)?.after(pane);

  let request = 0;
  async function load(fetch = false): Promise<GitView | null> {
    const id = ++request;
    let v: GitView;
    try {
      v = await host.call<GitView>('load', { fetch });
    } catch (e) {
      if (id === request) status.textContent = message(e);
      return null;
    }
    if (id !== request) return v;
    status.textContent = statusLine(v);
    fetchError.textContent = v.fetchError ? `GitHub could not be reached: ${v.fetchError}` : '';
    fetchError.hidden = !v.fetchError;
    commitBox.hidden = !v.canEdit;
    for (const el of remote) el.hidden = !v.linked;
    changesBox.hidden = !v.changes.length;
    changes.replaceChildren(
      ...v.changes.map((c) => {
        const li = make('li');
        li.append(make('span', 'mono', c.path), make('span', 'muted', c.status));
        return li;
      }),
    );
    if (!v.changes.length) diff.hidden = true;
    linkBox.hidden = !v.canManage;
    if (document.activeElement !== repo) repo.value = v.repo;
    if (document.activeElement !== branch) branch.value = v.linkedBranch;
    if (![...auto.options].some((o) => o.value === String(v.autoBackupMinutes))) auto.append(new Option(every(v.autoBackupMinutes), String(v.autoBackupMinutes)));
    auto.value = String(v.autoBackupMinutes);
    commits.replaceChildren(
      ...(v.commits.length
        ? v.commits.map((c) => {
            const li = make('li');
            const sub = make('span', 'sub', `${c.authorName}, ${new Date(c.date).toLocaleDateString()}, `);
            sub.append(make('span', 'mono', c.hash.slice(0, 7)));
            li.append(make('span', '', c.subject), sub);
            return li;
          })
        : [make('li', 'muted', 'No commits yet. Every edit is kept in the version history of the editor.')]),
    );
    return v;
  }

  const onKey = (ev: KeyboardEvent) => {
    if (ev.key !== 'Escape' || document.querySelector('dialog[open], .beeson-edit-menu')) return;
    ev.preventDefault();
    hide();
  };
  function hide(): void {
    if (pane.hidden) return;
    pane.hidden = true;
    html.classList.remove('beeson-git');
    window.removeEventListener('keydown', onKey, true);
    host.relayout();
    host.back()?.focus();
  }
  close.addEventListener('click', hide);
  return {
    open() {
      if (pane.hidden) {
        pane.hidden = false;
        html.classList.add('beeson-git');
        window.addEventListener('keydown', onKey, true);
        host.relayout();
      }
      pane.focus();
      void load();
    },
  };
}

(window as { BeesonGit?: GitEntry }).BeesonGit = { install };
