import type { AsideInfo, VersionInfo } from '../protocol.ts';

export type GitCommit = { hash: string; authorName: string; date: string; subject: string; person?: string | null; agent?: string | null; auto?: boolean; pushed?: boolean };
export type GitConflicts = {
  sha: string;
  person: string | null;
  authorName: string;
  date: string;
  slides: { slide: number; number: number }[];
  files?: string[];
};
export type GitView = {
  changes: { path: string; status: string }[];
  ahead: number;
  behind: number;
  fetchError: string | null;
  offline?: boolean;
  repo: string;
  url?: string | null;
  linkedBranch: string;
  autoBackupMinutes: number;
  linked: boolean;
  conflicts?: GitConflicts | null;
  inProgress?: string | null;
  looseCommits?: boolean;
  backupError?: string | null;
  staged?: boolean;
  commits: GitCommit[];
  canEdit: boolean;
  canManage: boolean;
};

export type Point = {
  kind: 'version' | 'commit' | 'aside';
  id: string;
  time: number;
  title: string;
  marked: boolean;
  person: string | null;
  name: string;
  agent: string | null;
  up: boolean;
  version?: VersionInfo;
};

export type Entry = { kind: 'day'; key: string; time: number } | { kind: 'mark'; key: string; point: Point } | { kind: 'fold'; key: string; points: Point[] };

const FILE = 'file';

const versionPoint = (v: VersionInfo): Point => ({ kind: 'version', id: v.id, time: v.time, title: v.name ?? '', marked: !!v.name, person: v.authors.find((a) => a !== FILE) ?? null, name: '', agent: v.origin?.harness ?? null, up: false, version: v });
const commitPoint = (c: GitCommit): Point => ({ kind: 'commit', id: c.hash, time: Date.parse(c.date), title: c.subject, marked: !c.auto, person: c.person ?? null, name: c.authorName, agent: c.agent ?? null, up: c.pushed === false });
const asidePoint = (a: AsideInfo): Point => ({ kind: 'aside', id: a.id, time: a.time, title: 'Set aside', marked: true, person: a.author, name: '', agent: null, up: false });

export const keyOf = (p: { kind: string; id: string }): string => `${p.kind}:${p.id}`;

const dayOf = (t: number): string => new Date(t).toDateString();

export function pointsOf(versions: VersionInfo[], commits: GitCommit[], asides: AsideInfo[]): Point[] {
  return [...commits.map(commitPoint), ...versions.map(versionPoint), ...asides.map(asidePoint)].map((p, i) => ({ p, i })).sort((a, b) => b.p.time - a.p.time || a.i - b.i).map((x) => x.p);
}

export function entriesOf(points: Point[]): Entry[] {
  const out: Entry[] = [];
  let day = '';
  for (const p of points) {
    if (dayOf(p.time) !== day) {
      day = dayOf(p.time);
      out.push({ kind: 'day', key: `day:${day}`, time: p.time });
    }
    const last = out[out.length - 1];
    if (p.marked) out.push({ kind: 'mark', key: keyOf(p), point: p });
    else if (last.kind === 'fold') last.points.push(p);
    else out.push({ kind: 'fold', key: '', points: [p] });
  }
  for (const e of out) if (e.kind === 'fold') e.key = `fold:${keyOf(e.points[e.points.length - 1])}`;
  return out;
}

export function listed(words: string[]): string {
  return words.length < 3 ? words.join(' and ') : `${words.slice(0, -1).join(', ')}, and ${words[words.length - 1]}`;
}

export const plural = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;

export const MINUTES = [0, 5, 15, 30, 60];
export const every = (minutes: number) => (minutes ? (minutes === 60 ? 'Every hour' : `Every ${minutes} min`) : 'No backups');

const LONGEST = 72;

export function messageOf(slides: number[], files: string[]): string {
  const numbers = [...new Set(slides)];
  if (numbers.length) {
    const text = `${numbers.length > 1 ? 'Slides' : 'Slide'} ${listed(numbers.map(String))}`;
    return text.length > LONGEST ? `${numbers.length} slides` : text;
  }
  const text = listed(files.map((f) => f.slice(f.lastIndexOf('/') + 1)));
  return text.length > LONGEST ? `${files.length} files` : text;
}
