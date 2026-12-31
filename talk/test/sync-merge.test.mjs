import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { apply, checksum } from '../src/session/patch.ts';
import { nearOf, placeNear } from '../src/sync/place.ts';
import { FORMAT } from '../src/sync/protocol.ts';
import { Order } from '../src/sync/talk.ts';
import { random } from './helpers/devices.mjs';

const MERGE_OF_FORMAT = { 1: 'FqgN83zINhvRH6uUY5zPJIp3EWt6fgTwj-3yYwoTd48' };

const DECK = `<!doctype html>\n<body>\n${Array.from({ length: 6 }, (_, i) => `<section>\n  <h2 title="A title">Slide ${i}</h2>\n  <p>Words of <b>slide ${i}</b> &amp; more 😀.</p>\n</section>\n`).join('')}</body>\n`;

function merged(seed) {
  const r = random(seed);
  const order = new Order(DECK, 0, []);
  const texts = [DECK];
  const hash = createHash('sha256');
  const patchesIn = (text) => {
    const at = Array.from({ length: 1 + r.int(3) }, () => text.indexOf(' ', r.int(text.length - 80))).sort((a, b) => a - b);
    return at.flatMap((start, i) => {
      if (start < 0 || start === at[i - 1]) return [];
      const most = Math.min(text.length, at[i + 1] ?? text.length);
      const end = r.chance(0.6) ? start : Math.min(most, text.indexOf(' ', start + 1) + 1 || most);
      return [{ start, end, text: r.chance(0.2) && end > start ? '' : r.chance(0.1) ? ' <b>w</b>' : ` w${r.int(1000)}` }];
    });
  };
  for (let n = 1; n <= 300; n++) {
    const base = Math.max(0, n - 1 - r.int(8));
    const wrong = r.chance(0.1);
    const text = wrong ? texts[base].replace('Words of', 'Other words before') : texts[base];
    const patches = patchesIn(text);
    const client = `client-${r.int(5)}`;
    const content = { sum: checksum(text), patches, near: nearOf(text, patches), ...(r.chance(0.05) ? { restores: [['client-9', n]] } : {}) };
    order.follow([{ n, client, seq: n, base, account: 1, time: 0, size: 0, content: r.chance(0.03) ? null : content }], n, () => {});
    texts[n] = order.text;
    hash.update(`${order.text}\n${JSON.stringify(order.table())}\n`);
  }
  assert.ok(order.placed > 0);
  return hash.digest('base64url');
}

test('a merge that gives another text has another format', () => {
  const found = createHash('sha256')
    .update(Array.from({ length: 10 }, (_, seed) => merged(seed)).join())
    .digest('base64url');
  assert.equal(
    found,
    MERGE_OF_FORMAT[FORMAT],
    'the text that a device makes of the same changes is another one than before, hence raise FORMAT in src/sync/protocol.ts, and add its value to MERGE_OF_FORMAT',
  );
});

const put = (text, patches, near) => apply(text, placeNear(text, patches, near));
const written = (from, words, by, text) => {
  const start = from.indexOf(words);
  const patches = [{ start, end: start + words.length, text: by }];
  return put(text, patches, nearOf(from, patches));
};

test('words are placed where the text around them is found, also after it has moved', () => {
  const moved = DECK.replace('<body>', `<body>\n${'<p>New.</p>\n'.repeat(3000)}`);
  assert.equal(written(DECK, 'slide 4', 'page 4', moved), moved.replace('slide 4', 'page 4'));
  assert.equal(written(DECK, 'slide 4', '', moved), moved.replace('slide 4', ''));
  const start = DECK.indexOf('.</p>');
  const patches = [
    { start, end: start, text: ' one' },
    { start: start + 1, end: start + 1, text: ' two' },
  ];
  assert.equal(put(moved, patches, nearOf(DECK, patches)), moved.replace('.</p>\n</section>', ' one. two</p>\n</section>'));
});

test('a text that has changed is not removed, and the words in its place are kept', () => {
  const other = DECK.replace('slide 4', 'slide four');
  const text = written(DECK, 'slide 4', 'page', other);
  assert.equal(text, other.replace('slide four', 'pageslide four'));
  assert.equal(written(DECK, 'slide 4', '', other), other);
});

test('words without a known place are not written into a tag, a letter, or another tag', () => {
  const inTag = DECK.indexOf('A title');
  const insert = (at, words) => put(DECK, [{ start: at, end: at, text: words }]);
  assert.equal(insert(inTag, 'words'), DECK.replace('"A title">', '"A title">words'));
  const inLetter = DECK.indexOf('😀') + 1;
  assert.equal(insert(inLetter, 'words'), DECK.replace('😀', '😀words'));
  const at = DECK.indexOf('Slide 0');
  assert.equal(insert(at, '</h2><p>words'), DECK.replace('Slide 0', '  wordsSlide 0'));
  assert.equal(insert(at, '<b>words</b><br>'), DECK.replace('Slide 0', '<b>words</b><br>Slide 0'));
  assert.equal(insert(DECK.length + 100, 'words'), `${DECK}words`);
  assert.equal(put(DECK, [{ start: 5, end: 5, text: '\ud800' }]), DECK);
});

function lettersSearched(run) {
  const { indexOf, lastIndexOf } = String.prototype;
  let letters = 0;
  String.prototype.indexOf = function (words, from = 0) {
    const at = indexOf.call(this, words, from);
    letters += (at < 0 ? this.length : at) - from;
    return at;
  };
  String.prototype.lastIndexOf = function (words, from = this.length) {
    const at = lastIndexOf.call(this, words, from);
    letters += from - at;
    return at;
  };
  try {
    run();
  } finally {
    Object.assign(String.prototype, { indexOf, lastIndexOf });
  }
  return letters;
}

test('the whole text of 5 MB is not searched for each of 2,000 changes without a known place', () => {
  const text = DECK.repeat(Math.ceil(5_000_000 / DECK.length));
  const patches = Array.from({ length: 2000 }, (_, i) => ({ start: i * 2000 + 40, end: i * 2000 + 40, text: 'w' }));
  const near = patches.map((_, i) => `${i} ${'other words '.repeat(4)}`.slice(0, 40));
  const letters = lettersSearched(() => assert.equal(placeNear(text, patches, near).length, 2000));
  assert.ok(letters < 100 * text.length, `${letters} letters`);
});
