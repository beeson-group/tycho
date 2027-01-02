import { balanced } from '../../editor/merge.ts';
import { apply, conflict, diff, mergePatches, type Patch } from '../patch.ts';
import type { Side } from '../replica.ts';
import type { Client } from './client.ts';
import type { Sync } from './sync.ts';
import { make, style } from './dom.ts';
import { setAside } from './history.ts';

const OFFLINE = 5000;

const CSS = `
dialog.beeson-session-conflicts .row button { min-height: 32px; }
dialog.beeson-session-conflicts li { overflow-wrap: anywhere; }
dialog.beeson-session-conflicts .conflict-item { margin: 0 0 10px; display: flex; flex-direction: column; gap: 6px; padding: 8px; border: 1px solid var(--ed-control-line); border-radius: 6px; }
dialog.beeson-session-conflicts .conflict-picks { display: flex; flex-wrap: wrap; gap: 6px; }
dialog.beeson-session-conflicts .conflict-picks button { min-height: 28px; padding: 0 10px; font: inherit; font-size: 12px; border: 1px solid var(--ed-control-line); border-radius: 5px; background: var(--ed-control); color: var(--ed-text); cursor: pointer; }
dialog.beeson-session-conflicts .conflict-picks button[aria-pressed="true"] { background: var(--ed-highlight); color: var(--ed-text); border-color: var(--ed-highlight); font-weight: 600; }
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

type Region = { start: number; end: number; mineText: string; theirsText: string };

export type Group = {
  start: number;
  end: number;
  ours: Patch[];
  theirs: Patch[];
  slide: number | null;
  mineText: string;
  theirsText: string;
  removed: boolean;
  both?: Region | null;
};

const touches = (p: Patch, start: number, end: number): boolean => (p.start === p.end ? p.start >= start && p.start <= end : p.start < end && p.end > start);
const within = (p: Patch, start: number, end: number): boolean => p.start >= start && p.end <= end;

function absorb(all: Patch[], start: number, end: number): [number, number] {
  for (let moved = true; moved; ) {
    moved = false;
    for (const p of all) {
      if (!touches(p, start, end) || within(p, start, end)) continue;
      start = Math.min(start, p.start);
      end = Math.max(end, p.end);
      moved = true;
    }
  }
  return [start, end];
}

export function conflictGroups(client: Client, base: string, mine: string, theirs: string): Group[] {
  const ourPatches = diff(base, mine);
  const theirPatches = diff(base, theirs);
  const all = [...ourPatches, ...theirPatches];
  const ranges: [number, number][] = [];
  for (const o of ourPatches) {
    const overlapping = theirPatches.filter((t) => conflict(o, t) && !(t.start === o.start && t.end === o.end && t.text === o.text));
    if (!overlapping.length) continue;
    const [start, end] = absorb(all, Math.min(o.start, ...overlapping.map((t) => t.start)), Math.max(o.end, ...overlapping.map((t) => t.end)));
    const prev = ranges.at(-1);
    if (prev && start <= prev[1]) {
      prev[0] = Math.min(prev[0], start);
      prev[1] = Math.max(prev[1], end);
    } else ranges.push([start, end]);
  }
  const groups: Group[] = ranges.map(([start, end]) => ({
    start,
    end,
    ours: ourPatches.filter((p) => touches(p, start, end)),
    theirs: theirPatches.filter((p) => touches(p, start, end)),
    slide: null,
    mineText: '',
    theirsText: '',
    removed: false,
  }));
  for (const g of groups) {
    g.slide = client.shell.slidesAt(base, [{ start: g.start, end: g.end, text: '' }])[0] ?? null;
    g.removed = g.ours.every((p) => !p.text);
    g.both = bothRegion(base, ourPatches, theirPatches, g.start, g.end);
    const mineSlice = g.both?.mineText ?? applySlice(base, g.start, g.end, g.ours);
    const theirsSlice = g.both?.theirsText ?? applySlice(base, g.start, g.end, g.theirs);
    g.mineText = snippet(mineSlice, { start: 0, end: mineSlice.length });
    g.theirsText = snippet(theirsSlice, { start: 0, end: theirsSlice.length });
  }
  groups.forEach((g, i) => {
    const b = g.both;
    if (!b) return;
    const clash = groups.some((h, j) => j !== i && (h.both ?? h).start < b.end && (h.both ?? h).end > b.start);
    if (clash) g.both = null;
  });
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

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const TAG = /<(\/?)([A-Za-z][\w:-]*)(?![\w:-])(?:[^<>"']|"[^"]*"|'[^']*')*?(\/?)>/g;

export function wholeElements(text: string): boolean {
  if (!wholeTags(text)) return false;
  const open: string[] = [];
  for (const m of text.matchAll(TAG)) {
    const name = m[2].toLowerCase();
    if (VOID.has(name) || m[3]) continue;
    if (!m[1]) open.push(name);
    else if (open.pop() !== name) return false;
  }
  return !open.length;
}

const WORDY = /[\p{L}\p{N}]/u;
const inTag = (base: string, at: number): boolean => base.lastIndexOf('<', at - 1) > base.lastIndexOf('>', at - 1);
const splitsWord = (base: string, at: number): boolean => at > 0 && at < base.length && WORDY.test(base[at - 1]) && WORDY.test(base[at]);

function* elements(text: string, offset = 0): Generator<{ name: string; from: number; to: number }> {
  const open: { name: string; at: number }[] = [];
  for (const m of text.matchAll(TAG)) {
    const name = m[2].toLowerCase();
    if (VOID.has(name) || m[3]) {
      if (!m[1]) yield { name, from: offset + m.index, to: offset + m.index + m[0].length };
      continue;
    }
    if (!m[1]) {
      open.push({ name, at: offset + m.index });
      continue;
    }
    const i = open.map((o) => o.name).lastIndexOf(name);
    if (i < 0) continue;
    const from = open[i].at;
    open.length = i;
    yield { name, from, to: offset + m.index + m[0].length };
  }
}

function enclosing(base: string, start: number, end: number): [number, number] | null {
  for (const { from, to } of elements(base)) if (from <= start && to >= end && (from < start || to > end)) return [from, to];
  return null;
}

const UNCOPIED = new Set(['p', 'li', 'ul', 'ol', 'div', 'table', 'tr', 'td', 'th', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figure', 'figcaption', 'blockquote', 'aside', 'pre', 'dl', 'dt', 'dd', 'img', 'picture', 'video', 'audio', 'svg', 'canvas', 'iframe', 'object', 'embed', 'tycho-viewer']);

const copiesUntouched = (base: string, all: Patch[], start: number, end: number): boolean =>
  [...elements(base.slice(start, end), start)].some(({ name, from, to }) => UNCOPIED.has(name) && (from > start || to < end) && !all.some((p) => touches(p, from, to)));

function bothRegion(base: string, ours: Patch[], theirs: Patch[], start: number, end: number): Region | null {
  const all = [...ours, ...theirs];
  for (let round = 0; round < 16; round++) {
    [start, end] = absorb(all, start, end);
    const mineText = applySlice(base, start, end, ours.filter((p) => within(p, start, end)));
    const theirsText = applySlice(base, start, end, theirs.filter((p) => within(p, start, end)));
    const edges = [start, end].every((at) => !inTag(base, at) && !splitsWord(base, at));
    if (edges && wholeElements(mineText) && wholeElements(theirsText)) {
      if (/<\/?section\b|\bid\s*=/i.test(mineText) || /<\/?section\b|\bid\s*=/i.test(theirsText)) return null;
      if (copiesUntouched(base, all, start, end)) return null;
      return { start, end, mineText, theirsText };
    }
    const outer = enclosing(base, start, end);
    if (!outer) return null;
    [start, end] = outer;
  }
  return null;
}

const joined = (theirsText: string, mineText: string): string =>
  !mineText ? theirsText : !theirsText ? mineText : /</.test(theirsText + mineText) ? `${theirsText}\n${mineText}` : `${theirsText} ${mineText}`;

export function resolvePerConflict(base: string, mine: string, theirs: string, groups: Group[], picks: Pick[]): string {
  const regions = groups.map((g, i) => {
    const both = (picks[i] ?? 'mine') === 'both' ? g.both : null;
    return { start: both?.start ?? g.start, end: both?.end ?? g.end, both };
  });
  const inRegion = (p: Patch) => regions.some((r) => touches(p, r.start, r.end));
  const cleanOurs = diff(base, mine).filter((p) => !inRegion(p));
  const cleanTheirs = diff(base, theirs).filter((p) => !inRegion(p));
  const chosen: Patch[] = [...mergePatches(cleanTheirs, cleanOurs, 'ours', base).patches];
  groups.forEach((g, i) => {
    const pick = picks[i] ?? 'mine';
    const both = regions[i].both;
    if (both) {
      chosen.push({ start: both.start, end: both.end, text: joined(both.theirsText, both.mineText) });
      return;
    }
    const text = pick === 'theirs' ? applySlice(base, g.start, g.end, g.theirs) : applySlice(base, g.start, g.end, g.ours);
    chosen.push({ start: g.start, end: g.end, text });
  });
  chosen.sort((a, b) => a.start - b.start || a.end - b.end);
  const out = apply(base, chosen);
  if (picks.includes('both') && balanced(mine) && !balanced(out)) {
    return resolvePerConflict(base, mine, theirs, groups, picks.map((p) => (p === 'both' ? 'mine' : p)));
  }
  return out;
}

export function rebaseChoice(shown: string, resolved: string, now: string, wins: Side = 'ours'): { text: string; clashes: number } {
  if (now === shown) return { text: resolved, clashes: 0 };
  const m = mergePatches(diff(shown, now), diff(shown, resolved), wins, shown);
  return { text: apply(shown, m.patches), clashes: m.conflicts.length };
}

const labelOf = (g: { slide: number | null; removed: boolean }): string => (g.removed ? (g.slide ? `Slide ${g.slide} (removed by you): ` : 'Removed by you: ') : g.slide ? `Slide ${g.slide}: ` : '');

export const snapshots = { setAside };

async function setAsideFirst(client: Client, text: string, reason: string): Promise<boolean> {
  try {
    await snapshots.setAside(text, reason);
    return true;
  } catch (e) {
    const d = client.shell.dialog({
      title: 'Your version could not be set aside',
      text: `${e instanceof Error ? e.message : String(e)} Your choices were not applied, and your version is kept.`,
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
    return false;
  }
}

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

export function askSummary(client: Client, base: string, mine: string, theirs: string, draft?: string): Promise<Side> {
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
    let text = draft ?? mine;
    if (draft === undefined) {
      try {
        text = client.port.text();
      } catch {}
    }
    snapshotOffline(client, text, 'Your version of these texts was not sent.');
    return 'theirs';
  });
}

export type Choice = { side: Side; resolved: string; custom: boolean; saved: boolean };

const BOTH_UNSAFE = 'Both versions cannot be kept here without breaking the markup of the slide';

export async function ask(client: Client, base: string, mine: string, theirs: string, draft: string | null): Promise<Choice | null> {
  style('conflicts', CSS);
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
      if (val === 'both' && !g.both) {
        btn.disabled = true;
        btn.title = BOTH_UNSAFE;
      }
      btn.addEventListener('click', () => {
        picks[idx] = val;
        buttons.forEach((b, j) => b.setAttribute('aria-pressed', String(choices[j][0] === val)));
      });
      buttons.push(btn);
      bar.append(btn);
    }
    item.append(bar);
    if (!g.both) item.append(make('div', 'conflict-diff', `${BOTH_UNSAFE}.`));
    li.append(item);
    list.append(li);
  });
  const slides = [...new Set(groups.flatMap((g) => (g.slide ? [g.slide] : [])))].sort((a, b) => a - b);
  const anyBoth = groups.some((g) => g.both);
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
      ...(anyBoth ? [{ label: 'Keep both', title: 'Keep both versions of these texts where the markup allows it', value: 'both' }] : []),
      { label: 'Keep mine', title: 'Apply your selected conflict choices', value: 'ours', primary: true },
    ],
    onButton: (value) => {
      if (value === 'download') client.shell.download(draft ?? mine);
    },
  });
  const off = client.on('ended', () => dialog.close('ours'));
  const value = await dialog.open('ours');
  off();
  dialog.el.remove();
  const chosen: Pick[] = value === 'theirs' ? groups.map(() => 'theirs') : value === 'both' ? groups.map(() => 'both') : picks;
  const custom = value === 'both' || (value !== 'theirs' && chosen.some((p) => p !== 'mine'));
  const side: Side = value === 'theirs' ? 'theirs' : 'ours';
  const resolved = resolvePerConflict(base, mine, theirs, groups, chosen);
  if (draft === null || (side === 'ours' && !custom)) return { side, resolved, custom, saved: false };
  const reason = side === 'theirs' ? 'Your version of these texts was not sent.' : value === 'both' ? 'Your offline version before keeping both edits.' : 'Your offline version before resolving conflicts.';
  if (!(await setAsideFirst(client, draft, reason))) return null;
  return { side, resolved, custom, saved: true };
}

export async function decide(client: Client, base: string, mine: string, theirs: string, latest: () => string): Promise<{ choice: Choice; shown: string; text: string; again: boolean } | null> {
  let from = base;
  let draft = mine;
  let shown = theirs;
  let saved = false;
  for (let again = false; ; again = true) {
    const choice = await ask(client, from, draft, shown, saved ? null : mine);
    if (!choice) return null;
    saved ||= choice.saved;
    const now = latest();
    const r = rebaseChoice(shown, choice.resolved, now);
    if (!r.clashes || client.ended) return { choice, shown: now, text: r.text, again: again || now !== shown };
    from = shown;
    draft = choice.resolved;
    shown = now;
  }
}

export function install(client: Client): void {
  const st = stateOf(client);
  client.on('dropped', (text) => void setAside(text, 'Your edit clashed with an edit of another person, and was dropped.').catch(() => {}));
  client.on('apart', (text) => snapshotOffline(client, text, ''));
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
  client.hooks.side = (sync, whole, ops, latest, latestOps) => {
    if (!st.armed) return null;
    st.armed = false;
    const { conflicts, theirs } = sync.conflicts(whole, ops);
    if (!conflicts.length) return 'ours';
    if (!client.managed) return askSummary(client, sync.agreed, sync.mine, theirs);
    return openTab(client, st, sync, () => sync.conflicts(latest ? latest() : whole, latestOps ? latestOps() : ops).theirs, theirs);
  };
}

async function openTab(client: Client, st: { armed: boolean }, sync: Sync, latest: () => string, theirs: string): Promise<Side | null> {
  const out = await decide(client, sync.agreed, sync.mine, theirs, latest);
  if (!out) {
    st.armed = true;
    return null;
  }
  const { choice, shown, text, again } = out;
  if (!again) {
    if (choice.custom) sync.edit(choice.resolved);
    return choice.side;
  }
  client.rewrite(() => rebaseChoice(shown, text, sync.base, choice.side).text);
  return 'theirs';
}
