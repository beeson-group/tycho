import { parseVersion, VERSION_NAME_MAX, type HistoryAnswer, type RestoreAnswer, type Restored, type Version, type VersionInfo } from '../protocol.ts';
import { placesOf, withSlide } from '../decks.ts';
import type { Client } from './client.ts';
import { make, style } from './dom.ts';
import { ChangesBox, CHANGES_CSS, messageFor, type Change, type Changes, type ChangeKind, type State } from './history-changes.ts';
import { ALL, Compare, type Choice, type Opened } from './history-compare.ts';
import { installGithub } from './history-github.ts';
import type { HistoryEntry, HistoryHost, HistoryPane } from './history.ts';
import { Timeline, TIMELINE_CSS } from './history-timeline.ts';
import { keyOf, plural, pointsOf, type GitConflicts, type GitView, type Point } from './history-types.ts';
import { dayLabel, timeOf, whenOf } from './labels.ts';

const RESTORE_WAIT = 5000;
const RETRIES = 4;
const USES: Record<Choice, 'github' | 'current'> = { other: 'github', mine: 'current' };

const STYLE = `
html.beeson-history :is(.beeson-edit-titlebar .beeson-edit-top, .beeson-edit-titlebar .primary, .beeson-edit-menubar, .beeson-edit-pane, .beeson-edit-nav .foot, .beeson-edit-objects, .beeson-edit-bottom) { opacity: 0.45; }
html.beeson-history .beeson-edit-sorter { visibility: hidden; }
:is(.beeson-session-history, .beeson-session-compare, .beeson-edit-nav .row[data-history]) { --ed-changed: #b97a08; --ed-added: #2b8a3e; }
@media (prefers-color-scheme: dark) { :is(.beeson-session-history, .beeson-session-compare, .beeson-edit-nav .row[data-history]) { --ed-changed: #e5a53a; --ed-added: #57c26a; } }
.beeson-session-history { flex: 1; min-height: 0; display: flex; flex-direction: column; color: var(--ed-text); font: 12px/18px var(--ed-font); }
.beeson-session-history .scroll { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; overflow-anchor: none; }
.beeson-session-history button { font: inherit; color: inherit; cursor: default; }
.beeson-session-history :is(button, input):focus-visible { outline: 2px solid var(--ed-focus); outline-offset: -2px; }
.beeson-session-history button.go:focus-visible { outline-offset: 1px; }
${CHANGES_CSS}
${TIMELINE_CSS}
@media (max-width: 599.98px) {
  .beeson-session-history { display: block; overflow: auto; overscroll-behavior: contain; overflow-anchor: none; }
  .beeson-session-history .scroll { overflow: visible; }
}
`;

type Selected = { kind: 'point'; key: string } | { kind: 'conflicts' };

const kindOf = (status: string): ChangeKind => (/[?A]/.test(status) ? 'A' : /D/.test(status) ? 'D' : 'M');

function install(client: Client, host: HistoryHost): HistoryPane {
  const shell = client.shell.history;
  const restoreWait = Number(new URLSearchParams(location.search).get('session-restore-wait')) || RESTORE_WAIT;
  const { toast, stopFollowing, presenceOf, undoable } = host;
  let el: HTMLElement | null = null;
  let box: ChangesBox;
  let timeline: Timeline;
  let compare: Compare | null = null;
  let answer: HistoryAnswer | null = null;
  let failed = false;
  let view: GitView | null = null;
  let gitError = '';
  let reading: Promise<void> | null = null;
  let next: { fetch: boolean; read: Promise<void> } | null = null;
  let on = false;
  let loaded = false;
  let selected: Selected | null = null;
  let start: { slide: number } | undefined;
  const picks = new Map<number, Choice>();
  let pickedFrom = '';
  let previewing = false;
  let shownTime: number | null = null;
  let midnight = 0;
  let release: (() => void) | null = null;
  let deferred: Promise<void> | null = null;
  let points: Point[] = [];
  let baseKey = '';
  let github = false;
  const texts = new Map<string, Promise<string>>();

  function fail(title: string, e: unknown): void {
    const d = client.shell.dialog({ title, text: e instanceof Error ? e.message : String(e), buttons: [{ label: 'OK', value: 'ok', primary: true }] });
    void d.open('ok').then(() => d.el.remove());
  }

  function build(): void {
    style('history', STYLE);
    el = make('div', 'beeson-session-history');
    box = new ChangesBox(client, open, fail);
    box.changed = render;
    timeline = new Timeline(client, host, (p) => choose({ kind: 'point', key: keyOf(p) }));
    timeline.timeOfVersion = (id) => answer?.versions.find((v) => v.id === id)?.time ?? null;
    timeline.el.addEventListener('fold', render);
    const scroll = make('div', 'scroll');
    scroll.append(timeline.el);
    el.append(box.el, scroll);
    shell.tab.panel.append(el);
    shell.tab.onShown(() => (shell.tab.shown() ? show() : hide()));
    host.onGit(connected);
    connected();
  }

  function connected(): void {
    const git = host.git();
    if (!git || github) return;
    github = true;
    installGithub({ client, git, tools: shell.tab.tools, view: () => view, reload: () => load(false), fail });
    if (on) void load(true);
  }

  function load(fetch: boolean): Promise<void> {
    if (!reading) return (reading = read(fetch).finally(() => (reading = null)));
    if (next) next.fetch ||= fetch;
    else {
      const wait = reading.catch(() => {}).then(() => {
        const { fetch } = next!;
        next = null;
        return load(fetch);
      });
      next = { fetch, read: wait };
    }
    return next.read;
  }

  async function read(fetch: boolean): Promise<void> {
    await Promise.all([loadVersions(), loadGit(fetch)]);
    await loadBase();
    loaded = true;
    box.linked = !!view?.linked;
    box.count();
    render();
  }

  async function loadVersions(): Promise<void> {
    try {
      answer = await client.transport.get<HistoryAnswer>('history', { token: client.token });
      failed = false;
    } catch {
      failed = true;
    }
  }

  async function loadGit(fetch: boolean): Promise<void> {
    const git = host.git();
    if (!git) return;
    try {
      const was = view;
      view = await git<GitView>('load', { fetch });
      if (!fetch && was?.fetchError && was.repo === view.repo) Object.assign(view, { fetchError: was.fetchError, offline: was.offline });
      const met = view.conflicts;
      if (met ? met.sha !== pickedFrom : !view.behind) picks.clear();
      if (met) pickedFrom = met.sha;
      gitError = '';
    } catch (e) {
      gitError = e instanceof Error ? e.message : String(e);
    }
  }

  function textOf(kind: Point['kind'], id: string): Promise<string> {
    const key = `${kind}:${id}`;
    const have = texts.get(key);
    if (have) return have;
    const read = kind === 'commit' ? host.git()!<{ text: string }>('deck', { ref: id }).then((a) => a.text) : page(kind, id);
    texts.set(key, read);
    if (texts.size > 6) texts.delete(texts.keys().next().value!);
    read.catch(() => texts.delete(key));
    return read;
  }

  async function page(kind: 'version' | 'aside', id: string): Promise<string> {
    const url = new URL(location.href);
    url.search = `?${kind}=${encodeURIComponent(id)}`;
    url.hash = '';
    const r = await fetch(url.href, { cache: 'no-store' });
    if (!r.ok) throw new Error(`The ${kind === 'version' ? 'version' : 'text'} could not be read`);
    return (await r.text()).replace(/^\ufeff/, '');
  }

  async function loadBase(): Promise<void> {
    if (host.git() && !view) return;
    const versions = answer?.versions ?? [];
    const head = view?.commits[0];
    let from: { kind: Point['kind']; id: string } | null = head ? { kind: 'commit', id: head.hash } : null;
    if (!view?.linked) {
      const tagged = versions.find((v) => v.name);
      if (tagged && (!head || tagged.time > Date.parse(head.date))) from = { kind: 'version', id: tagged.id };
      if (!from && versions.length) from = { kind: 'version', id: versions[versions.length - 1].id };
    }
    const key = from ? keyOf(from) : view?.linked ? 'none' : '';
    if (key === baseKey) return;
    if (!from) {
      baseKey = key;
      return box.setBase(key ? '' : null);
    }
    try {
      const text = await textOf(from.kind, from.id);
      baseKey = key;
      box.setBase(text);
    } catch {}
  }

  function changesOf(): Changes {
    const twice = view?.conflicts?.files ?? [];
    const changed = (view?.linked ? view.changes : []).filter((f) => !twice.includes(f.path) && (f.path !== 'index.html' || box.outside));
    const files = [...twice.map((path) => ({ path, kind: 'C' as const })), ...changed.map((f) => ({ path: f.path, kind: kindOf(f.status) }))];
    const conflicts = view?.conflicts ? box.conflicts(view.conflicts, picks) : [];
    const met = new Set(conflicts.map((c) => c.slide));
    return { slides: [...conflicts, ...box.slides.filter((c) => !met.has(c.slide))].sort((a, b) => a.number - b.number), files };
  }

  function stateOf(changes: Changes): State {
    const some = changes.slides.length + changes.files.length > 0;
    if (host.git() && !view) return { label: 'Commit and Sync', line: gitError, error: true, run: null, typed: true };
    if (!view?.linked) return { label: 'Tag Version', line: '', run: some ? tag : null, typed: true };
    if (view.inProgress) return { label: 'Commit and Sync', line: view.inProgress, run: null, typed: some };
    const met = view.conflicts?.slides ?? [];
    const message = met.length || picks.size ? `Merge origin/${view.linkedBranch} into ${view.linkedBranch}` : undefined;
    const left = met.filter((s) => !picks.has(s.slide)).length + (view.conflicts?.files?.length ?? 0);
    if (left) return { label: 'Resolve', line: plural(left, 'conflict'), message, run: async () => resolve(), opens: true, typed: false };
    const commit = (text: string) => (message ? merge(text, messageFor(changes)) : act('commit', { message: text, sync: true }));
    const pull = () => act('pull');
    const dirty = some || view.changes.length > 0 || view.ahead > 0;
    if (client.connection !== 'online' || view.offline) return { label: 'Sync', line: 'Offline', message, run: dirty ? commit : pull, typed: some || !!message };
    const wrong = view.fetchError ? `GitHub could not be reached: ${view.fetchError}` : view.backupError;
    const error = !!wrong;
    const line = wrong || (view.staged ? 'Staged changes' : '');
    if (dirty) return { label: 'Commit and Sync', line, error, message, run: commit, typed: some || !!message };
    if (view.behind || view.fetchError) return { label: 'Sync', line, error, run: pull, typed: false };
    return { label: 'Commit and Sync', line, run: null, typed: false };
  }

  async function act(op: 'commit' | 'pull', args: object = {}): Promise<boolean> {
    await client.flush();
    try {
      const { conflict } = await host.git()!<{ conflict: string | null }>(op, args);
      if (view) Object.assign(view, { fetchError: null, offline: false });
      return !!conflict;
    } finally {
      await load(false);
    }
  }

  async function merge(mergeMessage: string, message: string): Promise<boolean> {
    await client.flush();
    const met = view?.conflicts;
    const uses = (met?.slides ?? []).map(({ slide }) => ({ slide, pick: picks.get(slide) }));
    if (uses.some(({ pick }) => !pick)) {
      resolve();
      return true;
    }
    if (selected?.kind === 'conflicts') choose(null);
    try {
      for (const { slide, pick } of uses) await host.git()!('resolve', { sha: met!.sha, slide, use: USES[pick!] });
    } catch (e) {
      await load(false);
      throw e;
    }
    return act('commit', { message, mergeMessage, sync: true });
  }

  async function tag(message: string): Promise<void> {
    await client.flush();
    await client.transport.post<VersionInfo>('history/current/name', { token: client.token, name: Array.from(message).slice(0, VERSION_NAME_MAX).join('') });
    await load(false);
  }

  function open(c: Change): void {
    if (c.kind === 'C') {
      const met = view?.conflicts?.slides.find((x) => x.number === c.number);
      return resolve(met?.slide);
    }
    if (selected) choose(null);
    const slide = client.shell.slides.all()[c.slide];
    if (!slide) return;
    client.app.showSlide(slide);
    if (innerWidth < 600) close();
  }

  function resolve(slide?: number): void {
    const met = view?.conflicts;
    if (!met) return;
    const open = met.slides.find((s) => !picks.has(s.slide));
    if (slide === undefined && !open) return void resolveFile().catch((e) => fail('Resolve', e));
    start = { slide: slide ?? open!.slide };
    choose({ kind: 'conflicts' });
  }

  function render(): void {
    if (!el || !on || (reading && !loaded)) return;
    const versions = answer?.versions ?? [];
    points = pointsOf(versions, (view?.commits ?? []).map((c) => (view!.linked ? c : { ...c, pushed: true })), answer?.aside ?? []);
    let merged: number | null = null;
    if (answer && selected?.kind === 'point' && !points.some((p) => keyOf(p) === (selected as { key: string }).key)) {
      if (selected.key.startsWith('version:')) merged = shownTime;
      selected = null;
    }
    if (selected?.kind === 'conflicts' && !view?.conflicts?.slides.length) selected = null;
    const changes = changesOf();
    box.render(changes, stateOf(changes));
    let note: string | null = null;
    if (!answer) note = failed ? 'The versions cannot be read while the page is offline.' : 'Loading versions…';
    else if (!points.length) note = 'The deck does not have earlier versions yet.';
    timeline.render(points, selected?.kind === 'point' ? selected.key : null, note);
    showSelected();
    if (merged !== null) toast(`The version of ${whenOf(merged)} was merged into a later one.`);
  }

  function choose(next: Selected | null): void {
    selected = next;
    render();
  }

  function showSelected(): void {
    if (!selected) {
      compare?.hide();
      leave();
      return;
    }
    const point = points.find((p) => keyOf(p) === (selected as { key?: string }).key);
    if (selected.kind === 'point' && !point) return;
    const next = selected.kind === 'conflicts' ? conflictsOpened() : pointOpened(point!);
    enter();
    compare ??= new Compare(client, shell.tab.panel, fail, () => choose(null));
    void compare.open(next);
  }

  function pointOpened(p: Point): Opened {
    shownTime = p.time;
    const when = `${dayLabel(p.time)}, ${timeOf(p.time)}`;
    return {
      key: keyOf(p),
      read: () => textOf(p.kind, p.id),
      label: when,
      by: timeline.nameOf(p),
      now: 'Current',
      title: () => p.title || when,
      sub: (changes) => `${plural(changes.length, 'slide')} changed since then`,
      restore: {
        slide: ({ old, change }) => enterText((text) => withSlide(text, old, change.before, placesOf(old, text)[change.before]), { time: p.time, slide: true }, 'Restore Slide'),
        all: (old) => restoreAll(p, old),
      },
    };
  }

  function byOf(met: GitConflicts): string {
    const name = (met.person && client.known.find((k) => k.person === met.person)?.name) || met.authorName;
    return `${name}, ${timeOf(Date.parse(met.date))}`;
  }

  async function resolveFile(): Promise<void> {
    const met = view?.conflicts;
    const path = met?.files?.[0];
    if (!path) return;
    const d = client.shell.dialog({
      title: `${path} was changed twice`,
      text: `GitHub: ${byOf(met)}`,
      buttons: [
        { label: 'Later', value: 'later' },
        { label: 'Use GitHub', value: 'github' },
        { label: 'Use Current', value: 'current', primary: true },
      ],
    });
    const use = await d.open('later');
    d.el.remove();
    if (use !== 'github' && use !== 'current') return;
    await client.flush();
    const { conflicts } = await host.git()!<{ conflicts: GitConflicts | null }>('resolve', { sha: met.sha, path, use });
    if (view) view.conflicts = conflicts;
    render();
    box.go.click();
  }

  function conflictsOpened(): Opened {
    const met = view!.conflicts!;
    return {
      key: `conflicts:${met.sha}:${met.slides.map((s) => s.slide).join()}`,
      read: () => textOf('commit', met.sha),
      label: 'GitHub',
      by: byOf(met),
      now: 'Mine',
      only: met.slides,
      start,
      title: (change) => `Slide ${change?.number ?? met.slides[0].number} was changed twice`,
      sub: (changes, change) => `${Math.max(0, changes.indexOf(change!)) + 1} of ${plural(changes.length, 'slide')}`,
      picks: {
        of: (slide) => picks.get(slide),
        set: (slide, choice) => {
          if (pickedFrom !== met.sha) return resolve();
          picks.set(slide, choice);
          const at = met.slides.findIndex((s) => s.slide === slide);
          const open = [...met.slides.slice(at + 1), ...met.slides.slice(0, at)].find((s) => !picks.has(s.slide));
          if (open) resolve(open.slide);
          else render();
        },
      },
    };
  }

  async function restoreAll(p: Point, old: string): Promise<void> {
    if (p.kind === 'version') {
      await client.flush();
      await undoable(client, ALL, async () => {
        const a = await client.transport.post<RestoreAnswer>(`history/${encodeURIComponent(p.id)}/restore`, { token: client.token });
        await reached(a.v, old);
        return a.v;
      });
    } else await enterText(() => old, { time: p.time }, ALL);
    choose(null);
  }

  async function enterText(change: (text: string) => string | null, from: Pick<Restored, 'time' | 'slide'>, label: string): Promise<void> {
    for (let n = 1; ; n++) {
      await client.flush();
      const now = client.snapshot();
      if (!now || now.mine !== now.base) {
        if (n < RETRIES) continue;
        throw new Error('The deck is not saved yet.');
      }
      const text = change(now.mine);
      if (text === null) throw new Error('The slide could not be restored');
      try {
        await undoable(client, label, async () => {
          const a = await client.transport.post<RestoreAnswer>('history/replace', { token: client.token, v: now.v, text, ...from });
          await reached(a.v, text);
          return a.v;
        });
        compare?.refresh();
        return;
      } catch (e) {
        if (n >= RETRIES || (e as { status?: number }).status !== 409) throw e;
        await new Promise((done) => setTimeout(done, 300));
      }
    }
  }

  function reached(v: Version, text: string | null): Promise<void> {
    const want = parseVersion(v);
    return new Promise((done) => {
      let applied = false;
      const check = () => {
        const have = parseVersion(client.version);
        const past = !want || !have || have.epoch !== want.epoch || have.n >= want.n;
        if (past && (applied || (text !== null && client.port.text() === text))) finish();
      };
      const off = client.on('applied', () => {
        applied = true;
        check();
      });
      const timer = window.setInterval(check, 100);
      const limit = window.setTimeout(() => finish(), restoreWait);
      function finish(): void {
        off();
        clearInterval(timer);
        clearTimeout(limit);
        done();
      }
      check();
    });
  }

  function arm(): void {
    clearTimeout(midnight);
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
    midnight = window.setTimeout(() => {
      render();
      arm();
    }, next - now.getTime() + 100);
  }

  function enter(): void {
    if (previewing) return;
    previewing = true;
    getSelection()?.removeAllRanges();
    stopFollowing();
    presenceOf(client)?.set({ mode: 'history' });
    shell.setMode(true, () => choose(null));
  }

  function leave(): void {
    if (!previewing) return;
    previewing = false;
    shell.setMode(false);
    presenceOf(client)?.set({ mode: 'edit' });
    if (compare) compare.deferred = false;
    const go = release;
    release = deferred = null;
    go?.();
  }

  function openPane(aside?: string): void {
    if (client.connection === 'ended') return;
    if (!el) build();
    if (aside) {
      selected = { kind: 'point', key: `aside:${aside}` };
      if (!answer?.aside.some((a) => a.id === aside)) answer = null;
    }
    if (!on) shell.tab.set(true);
    else if (aside) void load(false);
  }

  function show(): void {
    if (on) return;
    on = box.on = true;
    arm();
    box.count();
    render();
    void load(false).then(() => (on && view?.linked ? load(true) : undefined));
  }

  function hide(): void {
    if (!on) return;
    on = box.on = false;
    box.stop();
    clearTimeout(midnight);
    selected = null;
    compare?.hide();
    leave();
  }

  function close(): void {
    if (on) shell.tab.set(false);
  }

  const reload = () => void (on && load(false));
  client.on('edited', () => box?.soon());
  client.on('base', () => box?.soon());
  client.on('history', (rev) => {
    if (rev !== answer?.rev) reload();
  });
  client.on('hello', reload);
  window.addEventListener('focus', reload);
  client.on('known', render);
  client.on('state', () => {
    if (on && failed && client.connection === 'online') reload();
    else render();
  });
  client.on('ended', () => close());
  return {
    open: openPane,
    close,
    defer() {
      if (!previewing) return null;
      if (!deferred) {
        deferred = new Promise((done) => (release = done));
        if (compare) compare.deferred = true;
        render();
      }
      return deferred;
    },
  };
}

(window as { BeesonHistory?: HistoryEntry }).BeesonHistory = { install };
