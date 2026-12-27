import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { insideOf } from './figures.mjs';

const ABOVE = join(import.meta.dirname, '..');
const OWN = realpathSync.native(existsSync(join(ABOVE, 'beeson.css')) ? join(ABOVE, '..') : ABOVE);

const isThere = (path) => {
  try {
    return Boolean(lstatSync(path));
  } catch {
    return false;
  }
};
const folderOf = (deck) => realpathSync.native(dirname(resolve(deck)));

export function talkOf(deck) {
  const dir = folderOf(deck);
  return existsSync(join(OWN, 'index.html')) && insideOf(OWN, relative(OWN, dir)) ? OWN : dir;
}

export function placeOf(deck, path) {
  const talk = talkOf(deck);
  let place = talk;
  for (const name of relative(talk, join(folderOf(deck), path)).split(sep)) {
    const next = join(place, name);
    const real = insideOf(talk, relative(talk, next));
    if (!real && (name.startsWith('.') || isThere(next))) return null;
    place = real ?? next;
  }
  return place;
}
