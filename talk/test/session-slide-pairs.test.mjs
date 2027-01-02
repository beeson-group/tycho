import assert from 'node:assert/strict';
import { test } from 'node:test';
import { moveAnchors, startTagAt } from '../src/session/anchor.ts';
import { diff } from '../src/session/patch.ts';
import { pairs, slideChanges, slidesOf } from '../src/session/slides.ts';

const deck = (...slides) => ['<!doctype html>', '<body>', ...slides.flatMap((lines) => ['<section>', ...lines.map((l) => `  ${l}`), '</section>']), '</body>', ''].join('\n');
const slide = (title, ...lines) => [`<h2>${title}</h2>`, ...lines];

function marksOf(before, after) {
  let delta = 0;
  return diff(before, after).map((p) => {
    const start = p.start + delta;
    delta += p.text.length - (p.end - p.start);
    return { start, end: start + p.text.length };
  });
}
const changes = (before, after) => slideChanges(before, slidesOf(before), after, slidesOf(after), marksOf(before, after));
const texts = (text) => slidesOf(text).map((s) => text.slice(s.start, s.end));
const paired = (before, after) => pairs(texts(before), texts(after), true, true).map((p) => [p.i, p.j]);

const INTRO = slide('Introduction', '<p>Transfers between libration point orbits cost little fuel.</p>');
const P1 = '<p>We shoot from the halo orbit along its unstable manifold toward the target.</p>';
const P2 = '<p>Each arc is corrected by a differential corrector until it meets the stable manifold.</p>';
const P3 = '<p>The cost of a transfer is the sum of the two impulses at its ends.</p>';
const NOTES = '<aside class="notes">Say that the corrector converges in a few steps.</aside>';
const METHOD = slide('Method', P1, P2, P3, NOTES);
const RESULTS = slide('Results', '<p>The transfer costs a third less than a direct one of the same duration.</p>');
const QUESTIONS = slide('Questions?');
const LONG = '<p>Where the manifolds do not meet, a short arc of the restricted problem joins them, found by a continuation in the energy from a transfer that is known, and the whole path is then corrected in the ephemeris model of the Sun, the Earth, and the Moon.</p>';
const LIST = ['<ul>', '<li>Find the halo orbit of the given energy.</li>', '<li>Grow its unstable manifold up to the section.</li>', '<li>Grow the stable manifold of the target orbit.</li>', '<li>Join the two manifolds with a short arc.</li>', '<li>Correct the whole path in the full model.</li>', '</ul>'];

const EDITS = {
  'the heading and the notes': [METHOD, slide('Our approach', P1, P2, P3, '<aside class="notes">Pause before the figure.</aside>')],
  'the heading and the last paragraph': [METHOD, slide('Our approach', P1, P2, '<p>A transfer costs less than a direct one.</p>', NOTES)],
  'the first and the last item of a list': [LIST, ['<ul>', '<li>Pick a halo orbit.</li>', ...LIST.slice(2, 5), '<li>Refine it.</li>', '</ul>']],
  'the heading, with a paragraph added in the middle': [METHOD, slide('Our approach', P1, P2, '<p>The corrector is a Newton method on the free times.</p>', P3, NOTES)],
  'the heading, with a long paragraph added after the last one': [METHOD, slide('Our approach', P1, P2, P3, LONG, NOTES)],
};

test('a slide whose start and end are edited in one version is changed and not removed', async (t) => {
  for (const [name, [x, y]] of Object.entries(EDITS)) {
    await t.test(name, () => {
      const one = deck(INTRO, x, RESULTS, QUESTIONS);
      const two = deck(INTRO, y, RESULTS, QUESTIONS);
      assert.deepEqual(paired(one, two), [[0, 0], [1, 1], [2, 2], [3, 3]]);
      assert.deepEqual(changes(one, two), { slides: [2] });
      assert.deepEqual(changes(two, one).slides, [2]);
      assert.deepEqual(changes(two, one).removed?.slides ?? [], []);
    });
  }
});

test('a slide whose start and end are edited is removed when it keeps less than half of its text in whole words', async (t) => {
  await t.test('a word that grew at the end of the kept text', () => {
    const one = deck(INTRO, slide('Results', '<p>A third less fuel on the halo orbit</p>', '<aside class="notes">Wait for questions.</aside>'));
    const two = deck(INTRO, slide('Method', '<p>A third less fuel on the halo orbits</p>', '<aside class="notes">Point at the figure.</aside>'));
    assert.deepEqual(paired(one, two), [[0, 0]]);
    assert.deepEqual(changes(one, two), { slides: [2], removed: { slides: [2], elements: 0 } });
  });
  await t.test('a word that grew at the start of the kept text', () => {
    const one = deck(INTRO, slide('Our results', '<p>We start the corrector from the halo orbit.</p>', '<aside class="notes">Look at the room.</aside>'));
    const two = deck(INTRO, slide('Results', '<p>We restart the corrector from the halo orbit.</p>', '<aside class="notes">Point at the figure.</aside>'));
    assert.deepEqual(paired(one, two), [[0, 0]]);
    assert.deepEqual(changes(one, two), { slides: [2], removed: { slides: [2], elements: 0 } });
  });
});

test('a slide whose start and end are edited in a version that removes a neighbor is changed, and the neighbor alone is removed', async (t) => {
  for (const [name, [x, y]] of Object.entries(EDITS)) {
    await t.test(`${name}, the next slide removed`, () => {
      const one = deck(INTRO, x, RESULTS, QUESTIONS);
      const two = deck(INTRO, y, QUESTIONS);
      assert.deepEqual(paired(one, two), [[0, 0], [1, 1], [3, 2]]);
      assert.deepEqual(changes(one, two), { slides: [2], removed: { slides: [3], elements: 0 } });
    });
    await t.test(`${name}, the slide before removed`, () => {
      const one = deck(INTRO, RESULTS, x, QUESTIONS);
      const two = deck(INTRO, y, QUESTIONS);
      assert.deepEqual(paired(one, two), [[0, 0], [2, 1], [3, 2]]);
      assert.deepEqual(changes(one, two), { slides: [2], removed: { slides: [2], elements: 0 } });
    });
  }
});

test('a slide replaced by another is removed, and slides moved or edited in place are not', async (t) => {
  const BETA = slide('Beta', '<p>Two impulses place the spacecraft on the stable manifold of the target.</p>');
  await t.test('a slide removed while a slide of other text is added at its place', () => {
    const summary = slide('Summary', '<p>Manifolds lower the cost of the transfer by a third, at a longer flight.</p>');
    const one = deck(INTRO, BETA, RESULTS);
    const two = deck(INTRO, summary, RESULTS);
    assert.deepEqual(paired(one, two), [[0, 0], [2, 2]]);
    assert.deepEqual(changes(one, two), { slides: [2], removed: { slides: [2], elements: 0 } });
  });
  await t.test('a slide replaced by one that shares less than half of the shorter text', () => {
    const other = slide('Gamma', '<p>The spacecraft leaves the halo orbit on a fast arc toward the Moon.</p>');
    const one = deck(INTRO, BETA, RESULTS);
    const two = deck(INTRO, other, RESULTS);
    assert.deepEqual(paired(one, two), [[0, 0], [2, 2]]);
    assert.deepEqual(changes(one, two), { slides: [2], removed: { slides: [2], elements: 0 } });
    assert.deepEqual(changes(two, one), { slides: [2], removed: { slides: [2], elements: 0 } });
  });
  await t.test('two slides of one picture each, both replaced', () => {
    const one = deck(INTRO, ['<img src="halo.png">'], ['<img src="manifold.png">'], QUESTIONS);
    const two = deck(INTRO, ['<img src="orbit.png">'], ['<img src="arc.png">'], QUESTIONS);
    assert.deepEqual(paired(one, two), [[0, 0], [1, 1], [2, 2], [3, 3]]);
    assert.deepEqual(changes(one, two), { slides: [2, 3] });
  });
  await t.test('a short slide replaced by one that shares one word with it', () => {
    const one = deck(INTRO, slide('Summary', '<p>arc continuation</p>'), RESULTS);
    const two = deck(INTRO, slide('Dynamics', '<p>The continuation of the family meets a fold.</p>'), RESULTS);
    assert.deepEqual(paired(one, two), [[0, 0], [2, 2]]);
    assert.deepEqual(changes(one, two), { slides: [2], removed: { slides: [2], elements: 0 } });
    assert.deepEqual(changes(two, one), { slides: [2], removed: { slides: [2], elements: 0 } });
  });
  await t.test('a slide of a short heading replaced by one that contains the two short words of its middle', () => {
    const one = deck(INTRO, slide('End of the talk'), QUESTIONS);
    const two = deck(INTRO, slide('Results', '<p>The transfer costs a third less than a direct one of the same duration.</p>'), QUESTIONS);
    assert.deepEqual(paired(one, two), [[0, 0], [2, 2]]);
    assert.deepEqual(changes(one, two), { slides: [2], removed: { slides: [2], elements: 0 } });
  });
  await t.test('a slide of a short heading and a picture replaced by one that shares two short words with it', () => {
    const one = deck(INTRO, slide('Shape of the orbit', '<img src="media/shape.png">'), QUESTIONS);
    const two = deck(INTRO, slide('Goal of the talk', '<img src="media/goal.png">'), QUESTIONS);
    assert.deepEqual(paired(one, two), [[0, 0], [2, 2]]);
    assert.deepEqual(changes(one, two), { slides: [2], removed: { slides: [2], elements: 0 } });
  });
  await t.test('a slide moved past others', () => {
    const one = deck(INTRO, METHOD, RESULTS, BETA, QUESTIONS);
    const two = deck(METHOD, RESULTS, BETA, INTRO, QUESTIONS);
    assert.equal(changes(one, two).removed, undefined);
    assert.equal(changes(two, one).removed, undefined);
  });
  await t.test('an empty heading that is filled', () => {
    const one = deck(INTRO, ['<h2></h2>', '<p></p>'], RESULTS, QUESTIONS);
    const two = deck(INTRO, slide('Results', '<p>Lower cost by a third.</p>'), RESULTS, QUESTIONS);
    assert.deepEqual(changes(one, two), { slides: [2] });
    assert.deepEqual(changes(two, one), { slides: [2] });
  });
});

const picture = (name, note) => [`<h2>${name}</h2>`, `<img src="media/${name.toLowerCase()}.jpg">`, '<p class="caption">Image credit: NASA/JPL-Caltech/SETI Institute</p>', `<aside class="notes">${note}</aside>`];
const OCEAN = slide('Ocean worlds', '<p>Three moons hold water under their ice.</p>');
const EUROPA = picture('Europa', 'Mention the ice shell.');
const TITAN = picture('Titan', 'Lakes of methane.');
const ENCELADUS = picture('Enceladus', 'Plumes at the south pole.');

function threadsOf(before, after, name) {
  const s = slidesOf(before).find((x) => before.slice(x.start, x.end).includes(`<h2>${name}`));
  const tag = { start: s.start, end: s.open, tag: 'section' };
  const items = [{ anchor: tag, slide: tag }, { anchor: startTagAt(before, before.indexOf(`<h2>${name}`)), slide: tag }];
  return moveAnchors(before, diff(before, after), after, items).items.map((it) => it.slide && /<h2>([^<]*)/.exec(after.slice(it.slide.start))[1]);
}

test('the threads of a slide are not handed to another slide that repeats the text of its middle', async (t) => {
  await t.test('a slide deleted and another added at its place, in an operation that edits another slide', () => {
    const before = deck(OCEAN, EUROPA, TITAN, QUESTIONS);
    const after = deck(slide('Ocean worlds', '<p>Four moons hold water under their ice.</p>'), ENCELADUS, TITAN, QUESTIONS);
    assert.deepEqual(threadsOf(before, after, 'Europa'), [null, null]);
  });
  await t.test('a slide deleted and another added at the end of the deck, as a Restore of the version before does it', () => {
    const before = deck(OCEAN, TITAN, QUESTIONS, ENCELADUS);
    const after = deck(OCEAN, EUROPA, TITAN, QUESTIONS);
    assert.deepEqual(threadsOf(before, after, 'Enceladus'), [null, null]);
  });
});

const plain = (x) => x.split(/<[^>]*>/).join('').replace(/\s+/g, ' ').trim();
const markup = (x) => x.slice(x.indexOf('>') + 1, x.lastIndexOf('<')).replace(/\s+/g, ' ').trim();
function endsOf(x, y) {
  let p = 0, s = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  return p + s;
}
function middleOf(x, y) {
  if (x.length > y.length) [x, y] = [y, x];
  x = ` ${x} `;
  const h = x.length >> 1;
  let k = y.length, best = 0;
  for (let p = y.indexOf(x[h]); k > 0 && p >= 0; p = y.indexOf(x[h], p + 1)) {
    let l = h, r = h;
    while (x[--l] === y[l + p - h]);
    while (x[++r] === y[r + p - h]);
    k -= r - l;
    while (++l < r && x[l] !== ' ');
    while (--r > l && x[r] !== ' ');
    if (x.slice(l + 1, r).split(' ').length > 2) best = Math.max(best, r - l + 1);
  }
  return best;
}
function pairsByEveryLetter(a, b, mid) {
  const n = a.length, m = b.length;
  const gain = (i, j) => {
    const read = plain(a[i]) || plain(b[j]) ? plain : markup;
    const x = read(a[i]), y = read(b[j]);
    const s = Math.max(endsOf(x, y), mid && (i === j || n - i === m - j) ? middleOf(x, y) : 0);
    return s > 0 && 2 * s >= Math.min(x.length, y.length) ? s : -1;
  };
  const score = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) score[i][j] = Math.max(score[i + 1][j], score[i][j + 1], gain(i, j) < 0 ? -1 : gain(i, j) + score[i + 1][j + 1]);
  const out = [];
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (gain(i, j) >= 0 && score[i][j] === gain(i, j) + score[i + 1][j + 1]) out.push([i++, j++]);
    else if (score[i][j] === score[i + 1][j]) i++;
    else j++;
  }
  return out;
}

test('over random talks, the changed slides are paired as by a comparison of every letter of every two slides', () => {
  let seed = 1065;
  const int = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const pick = (list) => list[int(list.length)];
  const WORDS = ['orbit', 'a', 'halo', 'the', 'energy', 'of', 'arc', 'Moon', 'x', 'manifold'];
  const text = () => Array.from({ length: pick([0, 1, 3, 8, 40]) }, () => pick(WORDS)).join(pick([' ', ' ', '  ', '\n']));
  const fresh = () => pick([
    () => `<h2>${text()}</h2>\n<p>${text()}</p>`,
    () => `<p>${text()}</p>`,
    () => `<img src="media/${pick(WORDS)}.png" style="left: ${int(30)}px">\n<img src="media/${pick(WORDS)}.png">`,
    () => `<p data-points="${'0 1 '.repeat(int(40))}">${pick(WORDS).repeat(1 + int(30))}</p>`,
  ])();
  const edit = (x) => {
    const at = int(x.length + 1);
    return x.slice(0, at) + pick(['', ' ', 'a', 'arc ', text()]) + x.slice(at + int(pick([1, 3, 20])));
  };
  let some = 0;
  for (let round = 0; round < 1500; round++) {
    const was = Array.from({ length: 1 + int(6) }, fresh);
    const now = was.map((x) => pick([() => x, () => edit(x), () => edit(edit(x)), fresh])());
    if (int(2)) now.splice(int(now.length + 1), int(2), ...Array.from({ length: int(3) }, () => pick([fresh(), pick(was)])));
    if (int(3) === 0) now.push(now.shift() ?? fresh());
    const a = was.map((x, k) => `<section id="a${k}">\n${x}\n</section>`), b = now.map((x, k) => `<section id="b${k}">\n${x}\n</section>`);
    for (const mid of [true, false]) {
      const wanted = pairsByEveryLetter(a, b, mid);
      assert.deepEqual(pairs(a, b, true, mid).map((p) => [p.i, p.j]), wanted, JSON.stringify({ a, b, mid }));
      some += wanted.length;
    }
  }
  assert.ok(some > 3000, `${some} pairs`);
});

