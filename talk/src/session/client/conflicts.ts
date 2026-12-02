import { apply, conflict, diff, mergePatches, type Patch } from '../patch.ts';
import type { Side } from '../replica.ts';
import type { Client } from './client.ts';
import { make, style } from './dom.ts';
import { setAside } from './history.ts';

const OFFLINE = 5000;

const CSS = `
dialog.beeson-session-conflicts .row button { min-height: 32px; }
dialog.beeson-session-conflicts li { overflow-wrap: anywhere; }
dialog.beeson-session-conflicts .conflict-item { margin: 0 0 10px; display: flex; flex-direction: column; gap: 6px; padding: 8px; border: 1px solid var(--ed-control-line); border-radius: 6px; }
dialog.beeson-session-conflicts .conflict-picks { display: flex; flex-wrap: wrap; gap: 6px; }
dialog.beeson-session-conflicts .conflict-picks button { min-height: 28px; padding: 0 10px; font: inherit; font-size: 12px; border: 1px solid var(--ed-control-line); border-radius: 5px; background: var(--ed-control); color: var(--ed-text); cursor: pointer; }
dialog.beeson-session-conflicts .conflict-picks button[aria-pressed="true"] { background: var(--ed-select); color: var(--ed-on-select); border-color: var(--ed-select); font-weight: 600; }
dialog.beeson-session-conflicts .conflict-diff { font-size: 12px; color: var(--ed-muted); display: grid; gap: 2px; }
`;

type State = { armed: boolean; offline: boolean };
const states = new WeakMap<Client, State>();

function stateOf(client: Client): State {
  let st = states.get(client);
  if (!st) states.set(client, (st = { armed: false, offline: false }));
  return st;
}

export function arm(client: Client): void {
  stateOf(client).armed = true;
}

function snippet(text: string, r: { start: number; end: number }): string {
  const a = text.lastIndexOf('\n', r.start - 1) + 1;
  const e = text.indexOf('\n', r.end > r.start ? r.end - 1 : r.end);
  const plain = text
    .slice(a, e < 0 ? text.length : e)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > 60 ? `${plain.slice(0, 59)}…` : plain;
}

type Item = { slide: number | null; text: string; removed: boolean };
function texts(client: Client, base: string, mine: string, theirs: string): Item[] {
  const others = diff(base, theirs);
  const found: { removed: boolean; r: { start: number; end: number; text: string } }[] = [];
  let delta = 0;
  for (const o of diff(base, mine)) {
    const at = o.start + delta;
    delta += o.text.length - (o.end - o.start);
    if (!others.some((t) => conflict(o, t) && !(t.start === o.start && t.end === o.end && t.text === o.text))) continue;
    found.push(o.text ? { removed: false, r: { start: at, end: at + o.text.length, text: '' } } : { removed: true, r: { start: o.start, end: o.end, text: '' } });
  }
  const slides = new Map<object, number | null>();
  for (const removed of [false, true]) for (const f of found) if (f.removed === removed) slides.set(f, client.shell.slidesAt(removed ? base : mine, [f.r])[0] ?? null);
  const out = new Map<string, Item>();
  for (const f of found) {
    const slide = slides.get(f) ?? null;
    const text = snippet(f.removed ? base : mine, f.r);
    out.set(`${slide}\n${f.removed}\n${text}`, { slide, text, removed: f.removed });
  }
  return [...out.values()];
}

export type Pick = 'mine' | 'theirs' | 'both';

type Group = {
  start: number;
  end: number;
  ours: Patch[];
  theirs: Patch[];
  slide: number | null;
  mineText: string;
  theirsText: string;
  removed: boolean;
};

export function conflictGroups(client: Client, base: string, mine: string, theirs: string): Group[] {
  const ourPatches = diff(base, mine);
  const theirPatches = diff(base, theirs);
  const groups: Group[] = [];
  for (const o of ourPatches) {
    const overlapping = theirPatches.filter((t) => conflict(o, t) && !(t.start === o.start && t.end === o.end && t.text === o.text));
    if (!overlapping.length) continue;
    const start = Math.min(o.start, ...overlapping.map((t) => t.start));
    const end = Math.max(o.end, ...overlapping.map((t) => t.end));
    const prev = groups.at(-1);
    if (prev && start <= prev.end) {
      prev.end = Math.max(prev.end, end);
      prev.ours.push(o);
      for (const t of overlapping) if (!prev.theirs.includes(t)) prev.theirs.push(t);
    } else {
      groups.push({ start, end, ours: [o], theirs: [...overlapping], slide: null, mineText: '', theirsText: '', removed: !o.text });
    }
  }
  for (const g of groups) {
    g.slide = client.shell.slidesAt(base, [{ start: g.start, end: g.end, text: '' }])[0] ?? null;
    const mineSlice = applySlice(base, g.start, g.end, g.ours);
    const theirsSlice = applySlice(base, g.start, g.end, g.theirs);
    g.mineText = snippet(mineSlice, { start: 0, end: mineSlice.length });
    g.theirsText = snippet(theirsSlice, { start: 0, end: theirsSlice.length });
    g.removed = g.ours.every((p) => !p.text);
  }
  return groups;
}

function applySlice(base: string, start: number, end: number, patches: Patch[]): string {
  const shifted = patches.map((p) => ({ start: p.start - start, end: p.end - start, text: p.text }));
  return apply(base.slice(start, end), shifted);
}

export function wholeTags(text: string): boolean {
  let tag = false;
  let quote = '';
  for (const c of text) {
    if (quote) {
      if (c === quote) quote = '';
    } else if (tag) {
      if (c === '"' || c === "'") quote = c;
      else if (c === '>') tag = false;
      else if (c === '<') return false;
    } else if (c === '<') tag = true;
    else if (c === '>') return false;
  }
  return !tag && !quote;
}

export function resolvePerConflict(base: string, mine: string, theirs: string, groups: Group[], picks: Pick[]): string {
  const inGroup = (p: Patch) => groups.some((g) => (p.start === p.end ? p.start >= g.start && p.start <= g.end : p.start < g.end && p.end > g.start));
  const cleanOurs = diff(base, mine).filter((p) => !inGroup(p));
  const cleanTheirs = diff(base, theirs).filter((p) => !inGroup(p));
  const chosen: Patch[] = [...mergePatches(cleanTheirs, cleanOurs, 'ours', base).patches];
  groups.forEach((g, i) => {
    const pick = picks[i] ?? 'mine';
    const theirsText = applySlice(base, g.start, g.end, g.theirs);
    const mineText = applySlice(base, g.start, g.end, g.ours);
    let text: string;
    if (pick === 'theirs') text = theirsText;
    else if (pick === 'both') {
      if (!theirsText || !wholeTags(theirsText) || !wholeTags(mineText)) text = mineText;
      else if (!mineText) text = theirsText;
      else text = /</.test(theirsText + mineText) ? `${theirsText}\n${mineText}` : `${theirsText} ${mineText}`;
    } else {
      text = mineText;
    }
    chosen.push({ start: g.start, end: g.end, text });
  });
  chosen.sort((a, b) => a.start - b.start || a.end - b.end);
  return apply(base, chosen);
}

const labelOf = (g: { slide: number | null; removed: boolean }): string => (g.removed ? (g.slide ? `Slide ${g.slide} (removed by you): ` : 'Removed by you: ') : g.slide ? `Slide ${g.slide}: ` : '');

function snapshotOffline(client: Client, text: string, reason: string): void {
  setAside(text, reason).catch((e: unknown) => {
    const d = client.shell.dialog({
      title: 'Your version could not be set aside',
      text: e instanceof Error ? e.message : String(e),
      buttons: [
        { label: 'Close', value: 'close' },
        { label: 'Download my version', value: 'download', primary: true },
      ],
      className: 'beeson-session-history-dialog',
    });
    void d.open('download').then((v) => {
      d.el.remove();
      if (v === 'download') client.shell.download(text);
    });
  });
}

function askSummary(client: Client, base: string, mine: string, theirs: string): Promise<Side> {
  const items = texts(client, base, mine, theirs);
  const list = make('ul');
  for (const i of items) list.append(make('li', '', `${labelOf(i)}${i.text ? `“${i.text}”` : 'a change without text'}`));
  const slides = [...new Set(items.flatMap((i) => (i.slide ? [i.slide] : [])))].sort((a, b) => a - b);
  const dialog = client.shell.dialog({
    title: 'Others changed texts that you edited offline',
    text: `You and others changed the texts below${client.shell.onSlides(slides)} while you were offline. Every other edit of yours and of the others is kept either way.`,
    body: items.length ? list : undefined,
    className: 'beeson-session-conflicts',
    dismissable: false,
    stay: ['download'],
    buttons: [
      { label: 'Download my version', title: 'Download the deck with your version of these texts', value: 'download' },
      { label: 'Keep theirs', title: 'Drop your edits of these texts, and keep the version of the others', value: 'theirs' },
      { label: 'Keep mine', title: 'Send your version of these texts', value: 'ours', primary: true },
    ],
    onButton: (value) => {
      if (value === 'download') client.shell.download(mine);
    },
  });
  const off = client.on('ended', () => dialog.close('ours'));
  return dialog.open('ours').then((value) => {
    off();
    dialog.el.remove();
    if (value !== 'theirs') return 'ours';
    let text = mine;
    try {
      text = client.port.text();
    } catch {}
    snapshotOffline(client, text, 'Your version of these texts was not sent.');
    return 'theirs';
  });
}

export function ask(client: Client, base: string, mine: string, theirs: string, onResolved?: (text: string) => void): Promise<Side> {
  style('conflicts', CSS);
  if (!client.managed) return askSummary(client, base, mine, theirs);
  const groups = conflictGroups(client, base, mine, theirs);
  const picks: Pick[] = groups.map(() => 'mine');
  const list = make('ul');
  groups.forEach((g, idx) => {
    const li = make('li');
    const item = make('div', 'conflict-item');
    item.append(make('div', '', `${labelOf(g)}${g.mineText ? `“${g.mineText}”` : 'a change without text'}`));
    if (g.theirsText && g.theirsText !== g.mineText) {
      const preview = make('div', 'conflict-diff');
      preview.append(make('span', '', `Mine: ${g.mineText || '(removed)'}`), make('span', '', `Theirs: ${g.theirsText}`));
      item.append(preview);
    }
    const bar = make('div', 'conflict-picks');
    const choices: [Pick, string][] = [
      ['mine', 'Keep mine'],
      ['theirs', 'Keep theirs'],
      ['both', 'Keep both'],
    ];
    const buttons: HTMLButtonElement[] = [];
    for (const [val, text] of choices) {
      const btn = make('button', '', text);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(picks[idx] === val));
      btn.addEventListener('click', () => {
        picks[idx] = val;
        buttons.forEach((b, j) => b.setAttribute('aria-pressed', String(choices[j][0] === val)));
      });
      buttons.push(btn);
      bar.append(btn);
    }
    item.append(bar);
    li.append(item);
    list.append(li);
  });
  const slides = [...new Set(groups.flatMap((g) => (g.slide ? [g.slide] : [])))].sort((a, b) => a - b);
  const dialog = client.shell.dialog({
    title: 'Others changed texts that you edited offline',
    text: `You and others changed the texts below${client.shell.onSlides(slides)} while you were offline. Every other edit of yours and of the others is kept either way.`,
    body: groups.length ? list : undefined,
    className: 'beeson-session-conflicts',
    dismissable: false,
    stay: ['download'],
    buttons: [
      { label: 'Download my version', title: 'Download the deck with your version of these texts', value: 'download' },
      { label: 'Keep theirs', title: 'Drop your edits of these texts, and keep the version of the others', value: 'theirs' },
      { label: 'Keep both', title: 'Keep both versions of these texts', value: 'both' },
      { label: 'Keep mine', title: 'Apply your selected conflict choices', value: 'ours', primary: true },
    ],
    onButton: (value) => {
      if (value === 'download') client.shell.download(mine);
    },
  });
  const off = client.on('ended', () => dialog.close('ours'));
  return dialog.open('ours').then((value) => {
    off();
    dialog.el.remove();
    let current = mine;
    try {
      current = client.port.text();
    } catch {}
    if (value === 'theirs') {
      snapshotOffline(client, current, 'Your version of these texts was not sent.');
      return 'theirs';
    }
    if (value === 'both' && groups.length) {
      snapshotOffline(client, current, 'Your offline version before keeping both edits.');
      onResolved?.(resolvePerConflict(base, mine, theirs, groups, groups.map(() => 'both')));
      return 'ours';
    }
    const customized = groups.length > 0 && picks.some((p) => p !== 'mine');
    if (customized) {
      snapshotOffline(client, current, 'Your offline version before resolving conflicts.');
      onResolved?.(resolvePerConflict(base, mine, theirs, groups, picks));
      return 'ours';
    }
    return 'ours';
  });
}

export function install(client: Client): void {
  const st = stateOf(client);
  client.on('dropped', (text) => void setAside(text, 'Your edit clashed with an edit of another person, and was dropped.').catch(() => {}));
  client.on('state', () => {
    if (client.connection === 'offline' || client.connection === 'no-host') {
      st.offline = true;
      return;
    }
    if (client.connection === 'online' && st.offline) {
      if (client.lostAt !== null && Date.now() - client.lostAt > OFFLINE && !client.acked()) st.armed = true;
      st.offline = false;
    }
    if (st.armed && client.acked()) st.armed = false;
  });
  client.hooks.side = (sync, whole, ops) => {
    if (!st.armed) return null;
    st.armed = false;
    const { conflicts, theirs } = sync.conflicts(whole, ops);
    if (!conflicts.length) return 'ours';
    return ask(client, sync.base, sync.mine, theirs, (resolved) => sync.edit(resolved));
  };
}
