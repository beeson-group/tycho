import assert from 'node:assert/strict';
import test from 'node:test';
import { changedElements, deckChanges, withSlide } from '../src/session/decks.ts';
import { mergeDecks } from '../src/session/merge-decks.ts';

const slide = (n, line = `Line ${n}.`) => `<section>\n  <h2>Title ${n}</h2>\n  <p>${line}</p>\n</section>`;
const deck = (slides, title = 'Talk') => `<!doctype html>\n<html>\n<head><title>${title}</title></head>\n<body>\n<div class="reveal"><div class="slides">\n\n${slides.join('\n\n')}\n\n</div></div>\n</body>\n</html>\n`;
const base = deck([1, 2, 3, 4].map((n) => slide(n)));

test('the changes of a deck name each modified, added, and deleted slide', () => {
  const after = deck([slide(1), slide(2, 'Changed.'), slide(4), '<section>\n  <h2>Quite different</h2>\n  <ul><li>New content</li></ul>\n</section>']);
  const { slides, outside } = deckChanges(base, after);
  assert.deepEqual(slides.map((c) => [c.kind, c.number]), [['M', 2], ['D', 3], ['A', 4]]);
  assert.equal(outside, false);
  assert.deepEqual(deckChanges(base, base), { slides: [], outside: false });
  const named = (names) => deck(names.split(' ').map((n) => `<section>\n  <h2>${n}</h2>\n</section>`));
  const kinds = deckChanges(named('gone xray moved lost yoke zulu whis two three'), named('moved newone two three xray yoke zulu whis')).slides.filter((c) => c.kind !== 'M');
  assert.deepEqual(kinds.map((c) => [c.kind, c.number]), [['D', 1], ['D', 4], ['A', 2]]);
  assert.deepEqual(deckChanges(base, base.replace('Talk', 'Other talk')), { slides: [], outside: true });
});

test('a moved slide is a change', () => {
  assert.deepEqual(deckChanges(base, deck([slide(2), slide(3), slide(4), slide(1)])).slides.map((c) => c.kind), ['M']);
});

test('one slide of an earlier deck replaces the current slide, or is put back at its place', () => {
  const now = deck([slide(1), slide(2, 'Changed.'), slide(3), slide(4, 'Also changed.')]);
  assert.equal(withSlide(now, base, 1, 1), deck([slide(1), slide(2), slide(3), slide(4, 'Also changed.')]));
  assert.equal(withSlide(deck([slide(1), slide(3), slide(4)]), base, 1, -1), base);
  assert.equal(withSlide(deck([slide(2), slide(3), slide(4)]), base, 0, -1), base);
  const old = deck([slide(1), slide('before', 'The fuel that is left after the burn.'), slide(3)]);
  const rewritten = deck([slide(1), slide('after', 'All the fuel left, once the burn is over.'), slide(3)]);
  const [{ before, after }] = deckChanges(old, rewritten).slides;
  assert.equal(withSlide(rewritten, old, before, after), old);
});

test('changes to different slides are merged, in one deck, with the changes outside the slides', () => {
  const ours = deck([slide(1), slide(2, 'Ours.'), slide(3), slide(4)]);
  const theirs = deck([slide(1), slide(2), slide(3, 'Theirs.'), slide(4), slide(5)], 'New name');
  assert.deepEqual(mergeDecks(base, ours, theirs), { text: deck([slide(1), slide(2, 'Ours.'), slide(3, 'Theirs.'), slide(4), slide(5)], 'New name'), conflicts: [] });
});

test('neighboring slides changed on two sides are merged without a question', () => {
  const ours = deck([slide(1), slide(2, 'Ours.'), slide(3), slide(4)]);
  const theirs = deck([slide(1, 'Theirs.'), slide(2), slide(3, 'Theirs.'), slide(4)]);
  assert.deepEqual(mergeDecks(base, ours, theirs), { text: deck([slide(1, 'Theirs.'), slide(2, 'Ours.'), slide(3, 'Theirs.'), slide(4)]), conflicts: [] });
});

test('a slide changed on both sides is a conflict until one side is chosen', () => {
  const ours = deck([slide(1), slide(2, 'Ours.'), slide(3), slide(4)]);
  const theirs = deck([slide(1), slide(2, 'Theirs.'), slide(3, 'Theirs.'), slide(4)]);
  const met = mergeDecks(base, ours, theirs);
  assert.deepEqual(met.conflicts, [{ ours: 1, theirs: 1, number: 2 }]);
  const current = mergeDecks(base, ours, theirs, (s) => s === slide(2, 'Theirs.'));
  assert.deepEqual(current, { text: deck([slide(1), slide(2, 'Ours.'), slide(3, 'Theirs.'), slide(4)]), conflicts: [] });
  assert.deepEqual(mergeDecks(base, withSlide(ours, theirs, 1, 1), theirs), { text: theirs, conflicts: [] });
});

test('the same change on both sides is no conflict', () => {
  const same = deck([slide(1), slide(2, 'Same.'), slide(3), slide(4)]);
  assert.deepEqual(mergeDecks(base, same, deck([slide(1), slide(2, 'Same.'), slide(3), slide(4, 'Theirs.')])).conflicts, []);
});

test('a slide deleted on one side and changed on the other is kept with its change', () => {
  const gone = deck([slide(1), slide(3), slide(4)]);
  const changed = deck([slide(1), slide(2, 'Changed.'), slide(3), slide(4)]);
  for (const [ours, theirs] of [[gone, changed], [changed, gone]]) {
    const { text, conflicts } = mergeDecks(base, ours, theirs);
    assert.deepEqual(conflicts, []);
    assert.equal(text.split('Changed.').length, 2);
    for (const n of [1, 2, 3, 4]) assert.equal(text.split(`Title ${n}<`).length, 2, `slide ${n} is in the deck once`);
  }
});

test('a slide moved here and changed there is moved with its change', () => {
  const ours = deck([slide(2), slide(3), slide(4), slide(1)]);
  const theirs = deck([slide(1, 'Theirs.'), slide(2), slide(3), slide(4)]);
  assert.equal(mergeDecks(base, ours, theirs).text, deck([slide(2), slide(3), slide(4), slide(1, 'Theirs.')]));
});

test('slides added on both sides at one place are all kept', () => {
  const ours = deck([slide(1), slide(2), slide(3), slide(4), slide('ours', 'A.')]);
  const theirs = deck([slide(1), slide(2), slide(3), slide(4), slide('theirs', 'B.')]);
  const { text } = mergeDecks(base, ours, theirs);
  assert.equal(text.split('Title ours').length, 2);
  assert.equal(text.split('Title theirs').length, 2);
  assert.equal(mergeDecks(base, ours, ours).text, ours);
});

test('of all pairs of one operation on each side, no slide that was added or changed is lost, and no deleted slide comes back', () => {
  const WORDS = ['orbit', 'thrust', 'moon', 'signal', 'budget'];
  const was = WORDS.map((word, i) => `<section><h2>${word} ${i}</h2><p>${`${word} `.repeat(6)}</p></section>`);
  const put = (at, count, ...slides) => was.toSpliced(at, count, ...slides);
  const operations = (side) => {
    const made = `<section><h1>${side}</h1><ul><li>${`${side} `.repeat(8)}</li></ul></section>`;
    const edited = (i) => was[i].replace('</p>', `${side}</p>`);
    const places = [0, 1, 2, 3, 4];
    return [
      ...[...places, 5].map((i) => [`insert at ${i}`, put(i, 0, made)]),
      ...places.flatMap((i) => [[`delete ${i}`, put(i, 1)], [`replace ${i}`, put(i, 1, made)], [`change ${i}`, put(i, 1, edited(i))]]),
      ...places.flatMap((i) => places.filter((j) => j !== i).map((j) => [`move ${i} to ${j}`, put(i, 1).toSpliced(j, 0, was[i])])),
    ];
  };
  const wrong = [];
  let count = 0;
  for (const [mine, ours] of operations('here')) {
    for (const [other, theirs] of operations('there')) {
      const { text, conflicts } = mergeDecks(deck(was), deck(ours), deck(theirs));
      count++;
      const inConflict = conflicts.flatMap((c) => [ours[c.ours], theirs[c.theirs]]);
      const wanted = new Set([...ours, ...theirs].filter((s) => !was.includes(s) || (ours.includes(s) && theirs.includes(s))));
      const found = text.match(/<section>.*?<\/section>/g) ?? [];
      const lost = [...wanted].filter((s) => !found.includes(s) && !inConflict.includes(s));
      const back = found.filter((s) => !wanted.has(s) && !inConflict.includes(s));
      if (lost.length || back.length || new Set(found).size !== found.length || !/^(<section>.*<\/section>\n\n)*<section>.*<\/section>$/.test(text.slice(text.indexOf('<section>'), text.lastIndexOf('</section>') + 10))) wrong.push(`${mine} | ${other}`);
    }
  }
  assert.equal(count, 41 * 41);
  assert.deepEqual(wrong, []);
});

test('only the changed elements of a slide are named, also inside an unchanged wrapper', () => {
  const slide = (title, note, open = '<section>') => `${open}<h2>${title}</h2><div class="cols"><p>One</p><p>${note}</p></div><p>Same</p></section>`;
  assert.deepEqual(changedElements(slide('A', 'x'), slide('A', 'x')), { before: [], after: [] });
  assert.deepEqual(changedElements(slide('A', 'x'), slide('B', 'x')), { before: [[{ name: 'h2', nth: 0, of: 1 }]], after: [[{ name: 'h2', nth: 0, of: 1 }]] });
  const inner = [[{ name: 'div', nth: 0, of: 1 }, { name: 'p', nth: 1, of: 2 }]];
  assert.deepEqual(changedElements(slide('A', 'x'), slide('A', 'y')), { before: inner, after: inner });
  assert.deepEqual(changedElements(slide('A', 'x'), slide('A', 'x', '<section data-background-color="#000">')), { before: [[]], after: [[]] });
  assert.deepEqual(changedElements('<section><p>One</p></section>', '<section><p>One</p><p>Two</p></section>'), { before: [], after: [[{ name: 'p', nth: 1, of: 2 }]] });
  assert.deepEqual(changedElements('<section><div>a <b>x</b></div></section>', '<section><div>c <b>x</b></div></section>'), { before: [[{ name: 'div', nth: 0, of: 1 }]], after: [[{ name: 'div', nth: 0, of: 1 }]] });
});
