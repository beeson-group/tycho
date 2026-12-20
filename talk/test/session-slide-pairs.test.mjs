import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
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

test('a short slide whose start and end are edited in one version is changed and not removed', async (t) => {
  await t.test('its heading, paragraph, and notes each gain a word', () => {
    const noted = (k, heading = '', text = '', note = '') => [`<h2>Slide ${k}${heading}</h2>`, `<p>Text ${k}${text}</p>`, `<aside class="notes">Note ${k}${note}</aside>`];
    const one = deck(noted(1), noted(2, ' v4 v3 v2 v1 v0', ' v4', ' v3 v1'), noted(3), noted(4));
    const two = deck(noted(1), noted(2, ' v5 v4 v3 v2 v1 v0', ' v5 v4', ' v5 v3 v1'), noted(3), noted(4));
    assert.deepEqual(paired(one, two), [[0, 0], [1, 1], [2, 2], [3, 3]]);
    assert.deepEqual(changes(one, two), { slides: [2] });
  });
  await t.test('its heading and notes, with a long paragraph added before its paragraph', () => {
    const one = deck(INTRO, slide('Results', '<p>The transfer costs a third less.</p>', '<aside class="notes">Slow down here.</aside>'));
    const two = deck(INTRO, slide('Findings', LONG, '<p>The transfer costs a third less.</p>', '<aside class="notes">Slow down.</aside>'));
    assert.deepEqual(paired(one, two), [[0, 0], [1, 1]]);
    assert.deepEqual(changes(one, two), { slides: [2] });
  });
  await t.test('its heading taken off and notes added, where its kept text starts with a word of one letter', () => {
    const kept = '<p>A third less fuel is spent on the halo orbit.</p>';
    const one = deck(INTRO, slide('The cost of the transfer between two orbits', kept));
    const two = deck(INTRO, [kept, '<aside class="notes">Point at the figure, and then wait for questions from the room.</aside>']);
    assert.deepEqual(paired(one, two), [[0, 0], [1, 1]]);
    assert.deepEqual(changes(one, two), { slides: [2], removed: { slides: [], elements: 1 } });
  });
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

function fastest(f) {
  let best = Infinity;
  for (let r = 0; r < 5; r++) {
    const start = performance.now();
    f();
    best = Math.min(best, performance.now() - start);
  }
  return best;
}

test('slides replaced by slides of other text are paired in about the time that a pairing by the start and the end takes', { timeout: 120_000 }, () => {
  const text = (k) => `<section>\n  <h2>Slide ${k} of the talk</h2>\n  <p>Paragraph ${(k * 7919) % 10007} reads ${(k * 104729).toString(36)} and ${(k * 15485863).toString(36)}.</p>\n</section>`;
  const a = Array.from({ length: 400 }, (_, k) => text(k));
  const b = Array.from({ length: 399 }, (_, k) => text(400 + k));
  for (let attempt = 1; ; attempt++) {
    const half = fastest(() => pairs(a, b, true, true));
    const ends = fastest(() => pairs(a, b, false));
    if (half < 3 * ends) break;
    assert.ok(attempt < 3, `${half.toFixed(1)} ms with half against ${ends.toFixed(1)} ms without`);
  }
});

test('a long slide of one repeated word, edited at the start and the end, is paired in a time linear in its length', { timeout: 120_000 }, () => {
  const other = '<section>\n  <h2>Other</h2>\n</section>';
  const run = (k) => {
    const a = [other, `<section>\n  <p>A ${'0 '.repeat(k)}B</p>\n</section>`];
    const b = [`${other}\n`, `<section>\n  <p>C ${'0 '.repeat(k)}D</p>\n</section>`];
    return fastest(() => assert.equal(pairs(a, b, true, true).length, 2));
  };
  for (let attempt = 1; ; attempt++) {
    const small = run(10_000);
    const large = run(40_000);
    if (large < 8 * small) break;
    assert.ok(attempt < 3, `${large.toFixed(1)} ms for 4 times the length against ${small.toFixed(1)} ms`);
  }
});

test('a long slide replaced at its place by a slide without the letter at its middle is paired in a time linear in its length', { timeout: 120_000 }, () => {
  const other = '<section>\n  <h2>Other</h2>\n</section>';
  const run = (k) => {
    const a = [other, `<section>\n  <p>${'a'.repeat(k)}</p>\n</section>`];
    const b = [`${other}\n`, `<section>\n  <p>${'b'.repeat(2 * k)}</p>\n</section>`];
    return fastest(() => assert.equal(pairs(a, b, true, true).length, 1));
  };
  for (let attempt = 1; ; attempt++) {
    const small = run(10_000);
    const large = run(40_000);
    if (large < 8 * small) break;
    assert.ok(attempt < 3, `${large.toFixed(1)} ms for 4 times the length against ${small.toFixed(1)} ms`);
  }
});

test('a slide whose long run without spaces is replaced, e.g. the data of a plot, is paired in a time linear in its length', { timeout: 120_000 }, () => {
  const other = '<section>\n  <h2>Other</h2>\n</section>';
  const data = (k, seed) => JSON.stringify(Array.from({ length: k }, (_, i) => [i, ((i * 7919 + seed) % 10007) / 10007]));
  const plot = (k, seed) => `<section>\n  <h2>Results</h2>\n  <script type="application/json">${data(k, seed)}</script>\n</section>`;
  const run = (k) => {
    const a = [other, plot(k, 1)];
    const b = [`${other}\n`, plot(k, 4001)];
    return fastest(() => pairs(a, b, true, true));
  };
  for (let attempt = 1; ; attempt++) {
    const small = run(8_000);
    const large = run(64_000);
    if (large < 24 * small) break;
    assert.ok(attempt < 3, `${large.toFixed(1)} ms for 8 times the length against ${small.toFixed(1)} ms`);
  }
});

test('the slides of two decks of 8000 slides each are paired within a bounded memory', { timeout: 120_000 }, () => {
  const code = `import assert from 'node:assert/strict';
import { pairs } from ${JSON.stringify(new URL('../src/session/slides.ts', import.meta.url).href)};
const of = (name, k) => Array.from({ length: k }, (_, i) => '<section><h2>' + name + ' ' + i + '</h2></section>');
const a = of('A', 8000);
pairs(a, of('B', 8000), true, true);
pairs(a, of('B', 8000));
pairs(a, of('C', 7000));
assert.equal(pairs(a, [...a.slice(1), a[0]], true, true).filter((p) => p.same).length, 7999);`;
  const run = spawnSync(process.execPath, ['--max-old-space-size=128', '--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr.slice(-2000));
});

test('the slides of a section that holds many slides are found in linear time', () => {
  const text = `<section>${'<section><h2>x</h2></section>'.repeat(100_000)}</section>`;
  const start = performance.now();
  assert.equal(slidesOf(text).length, 100_000);
  assert.ok(performance.now() - start < 5000, `${performance.now() - start} ms`);
});

test('the elements of a changed slide are compared in linear time when its end tags close no open element', () => {
  const heavy = (heading) => `<body>\n<section>\n<h2>${heading}</h2>\n${'<b>'.repeat(40_000)}${'</i>'.repeat(40_000)}\n</section>\n</body>\n`;
  const start = performance.now();
  assert.deepEqual(changes(heavy('Alpha beta gamma'), heavy('Alpha beta delta')), { slides: [1] });
  assert.ok(performance.now() - start < 5000, `${performance.now() - start} ms`);
});
