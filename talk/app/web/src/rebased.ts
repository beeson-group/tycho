import { follow, onlyMoved, type Move } from '../../../src/references.ts';
import { apply, mergeTexts } from '../../../src/session/patch.ts';

export function rebased(base: string, theirs: string, mine: string, path: string, moves: readonly Move[]): string | null {
  const moved = (text: string, list: readonly Move[]) => list.reduce((now, move) => apply(now, follow(now, path, [move])), text);
  if (!onlyMoved(moved(base, moves.slice(0, -1)), theirs, path, moves.slice(-1))) return null;
  return mergeTexts(moved(base, moves), theirs, moved(mine, moves));
}
