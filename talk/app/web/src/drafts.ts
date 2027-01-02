import type { Move } from '../../../src/references.ts';

export type Draft = { text: string; version: string; base: string; renames: number; sent: Set<string> };
export type Edits = { drafts: Map<string, Draft>; saves: Map<string, Promise<void>>; renames: Move[] };

const talks = new Map<string, Edits>();
const ask = (ev: Event) => ev.preventDefault();

export function editsOf(talk: string): Edits {
  const edits = talks.get(talk) ?? { drafts: new Map(), saves: new Map(), renames: [] };
  talks.set(talk, edits);
  return edits;
}

export function keep({ drafts }: Edits, path: string, draft: Draft | null): void {
  if (draft) drafts.set(path, draft);
  else drafts.delete(path);
  if ([...talks.values()].some((talk) => talk.drafts.size)) window.addEventListener('beforeunload', ask);
  else window.removeEventListener('beforeunload', ask);
}
