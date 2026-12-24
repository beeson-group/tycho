import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export const FIGURES = ['Explain concepts, visually', 'Color the terms and the points', 'Embedding TyCHO scenes'];

const slideOf = (text, heading) => [...text.matchAll(/^<section[\s\S]*?^<\/section>/gm)].map(([slide]) => slide).find((slide) => slide.includes(`<h2>${heading}</h2>`));

export function deckWithFigures(headings = FIGURES) {
  const figures = readFileSync('test-deck-3d.html', 'utf8');
  return headings.reduce((text, heading) => {
    const [from, to] = [slideOf(text, heading), slideOf(figures, heading)];
    assert.ok(from && to && from !== to, `the slide "${heading}" is in both decks, and its figure in one`);
    return text.replace(from, () => to);
  }, readFileSync('test-deck.html', 'utf8'));
}
