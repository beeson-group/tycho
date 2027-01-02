import assert from 'node:assert/strict';
import test from 'node:test';
import { apply, checksum, diff, shiftOffset, valid } from '../src/session/patch.ts';
import { Device } from '../src/sync/device.ts';
import { Order } from '../src/sync/order.ts';
import { compose, composed, PatchedText, wordDiff } from '../src/sync/patches.ts';
import { random } from './helpers/devices.mjs';

const DECK = `<body>\n${Array.from({ length: 4 }, (_, i) => `<section>\n  <h2>Slide ${i}</h2>\n  <p>Words of slide ${i}.</p>\n</section>\n`).join('')}</body>\n`;
const SLIDE = DECK.slice(DECK.indexOf('<section>'), DECK.indexOf('</section>') + '</section>\n'.length);

const edit = (device, text) => device.change(diff(device.text, text));

const randomPatches = (r, length, most = 3) => {
  const at = Array.from({ length: 2 * (1 + r.int(most)) }, () => r.int(length + 1)).sort((a, b) => a - b);
  return Array.from({ length: at.length / 2 }, (_, i) => ({
    start: at[2 * i],
    end: r.chance(0.5) ? at[2 * i] : at[2 * i + 1],
    text: r.chance(0.3) ? '' : 'wxyz'.slice(r.int(4)),
  })).filter(({ start, end, text }) => end > start || text);
};

class Talk {
  stored = [];
  constructor(text, ...clients) {
    this.text = text;
    this.devices = clients.map((client) => new Device(client, new Order(text, 0)));
  }
  order() {
    const order = new Order(this.text, 0);
    order.follow(this.stored, this.stored.length);
    return order;
  }
  send(device) {
    const flight = device.takeOff();
    if (!flight || flight.answer) return;
    const { client } = device;
    const { base, seq, patches } = flight;
    const earlier = this.stored.find((one) => one.client === client && one.seq === seq);
    const isLate = !earlier && this.stored.some((one) => one.client === client && one.n > base);
    flight.answer = earlier?.n ?? (isLate ? 'late' : this.stored.length + 1);
    if (!earlier && !isLate) this.stored.push({ n: flight.answer, base, client, seq, content: { patches, sum: device.order.sumFor(base) } });
  }
  receive(device, to = this.stored.length) {
    const { text } = device;
    const patches = device.follow(this.stored.slice(device.order.n, to), to);
    if (device.flight?.answer === 'late') device.sendAgain();
    assert.equal(apply(text, patches), device.text);
    return patches;
  }
  settle() {
    for (let round = 0; round < 3; round++)
      for (const device of this.devices) {
        this.send(device);
        for (const one of this.devices) this.receive(one);
      }
    for (const device of this.devices) {
      assert.equal(device.isUnsent, false);
      assert.equal(device.text, this.order().text);
    }
    return this.devices[0].text;
  }
}

test('two lists of patches are composed to one that gives the same text', () => {
  const r = random(1);
  const text = 'abcdefghijklmnopqrst';
  for (let i = 0; i < 5000; i++) {
    const lists = [];
    let now = text;
    for (let k = 0; k < 1 + r.int(5); k++) {
      lists.push(randomPatches(r, now.length));
      now = apply(now, lists.at(-1));
    }
    assert.equal(apply(text, composed(lists)), now, JSON.stringify(lists));
  }
});

test('the difference of two texts gives the other text, and a line that lost most of its words is replaced as a whole', () => {
  const r = random(2);
  const words = ['halo', 'orbit', 'ship', 'é', 'fuel', 'the', 'of', '<b>far</b>', '&amp;'];
  const line = () => `<p>${Array.from({ length: r.int(8) }, () => words[r.int(words.length)]).join(' ')}</p>\n`;
  for (let i = 0; i < 2000; i++) {
    const base = Array.from({ length: r.int(6) }, line);
    const next = base.flatMap((one) =>
      r.chance(0.2) ? [] : r.chance(0.3) ? [one.replace(words[r.int(words.length)], words[r.int(words.length)])] : r.chance(0.2) ? [line()] : [one],
    );
    if (r.chance(0.3)) next.splice(r.int(next.length + 1), 0, line());
    const ends = ['', '\n', 'halo'];
    const [before, after] = [base, next].map((lines) => ends[r.int(3)] + lines.join('') + ends[r.int(3)]);
    const patches = wordDiff(before, after);
    assert.ok(valid(patches, before.length, before), JSON.stringify(patches));
    assert.equal(apply(before, patches), after);
  }
  assert.deepEqual(wordDiff('a\none two three four\nb', 'a\none of some others\nb'), [{ start: 2, end: 21, text: 'one of some others\n' }]);
  const [old, now] = ['Orbits', 'Ships'].map((words) => `<h2 class="title">${words}</h2>\n`);
  assert.deepEqual(wordDiff(old, now), [{ start: 0, end: old.length, text: now }]);
  const many = (indent, n) => Array.from({ length: n }, (_, i) => `${indent}a${i % 50} of many lines b${i % 30}\n`).join('');
  assert.ok(wordDiff(many('', 400), many('  ', 401)).length > 300);
  assert.equal(wordDiff(many('', 600), many('  ', 601)).length, 1);
});

test('the letters of a word are composed to one patch, and a letter that was typed and removed to none', () => {
  const typed = [...'word'].map((text, i) => [{ start: 5 + i, end: 5 + i, text }]);
  assert.deepEqual(composed(typed), [{ start: 5, end: 5, text: 'word' }]);
  assert.deepEqual(compose([{ start: 5, end: 5, text: 'w' }], [{ start: 5, end: 6, text: '' }]), []);
  assert.deepEqual(compose([{ start: 5, end: 8, text: '' }], [{ start: 5, end: 5, text: 'new' }]), [{ start: 5, end: 8, text: 'new' }]);
});

test('close unsent edits stay apart, so that the word of another person lands between them', () => {
  const talk = new Talk('<p>The halo is near the orb.</p>', 'ann', 'ben');
  const [ann, ben] = talk.devices;
  edit(ben, ben.text.replace('orb', 'orb today'));
  talk.send(ben);
  for (const letter of ['s']) edit(ann, ann.text.replace('halo ', `halo${letter} `));
  edit(ann, ann.text.replace('orb', 'orbi'));
  edit(ann, ann.text.replace('orbi', 'orbit'));
  assert.equal(talk.settle(), '<p>The halos is near the orbit today.</p>');
});

for (const [who, other] of [
  ['ann', 'ben'],
  ['ben', 'ann'],
])
  test(`two words that are typed letter by letter at one caret are whole, with ${who} first`, () => {
    for (let seed = 0; seed < 400; seed++) {
      const r = random(seed);
      const space = seed % 2 ? ' ' : '';
      const talk = new Talk('<p>Words.</p>', who, other);
      const words = [`${space}alpha`, `${space}omega`];
      const typed = [0, 0];
      const carets = talk.devices.map(({ text }) => text.indexOf('.</p>'));
      while (typed.some((n, i) => n < words[i].length)) {
        const i = r.int(2);
        const device = talk.devices[i];
        const word = words[i];
        if (typed[i] < word.length) {
          const at = carets[i]++;
          device.change([{ start: at, end: at, text: word[typed[i]++] }]);
        }
        for (const [k, one] of talk.devices.entries()) {
          if (r.chance(0.5)) talk.send(one);
          if (r.chance(0.4)) carets[k] = shiftOffset(carets[k], talk.receive(one, one.order.n + r.int(talk.stored.length - one.order.n + 1)), false);
        }
      }
      const text = talk.settle();
      for (const word of words) assert.ok(text.includes(word), `talk ${seed}: ${text}`);
      assert.equal(text.length, '<p>Words.</p>'.length + words.join('').length);
    }
  });

test('an unsent edit that conflicts with a stored one is set aside, and the other edits of the person are sent', () => {
  const talk = new Talk(DECK, 'ann', 'ben');
  const [ann, ben] = talk.devices;
  edit(ben, DECK.replace(SLIDE, ''));
  talk.send(ben);
  edit(ann, DECK.replace('Words of slide 0', 'Words of Ann'));
  edit(ann, ann.text.replace('Slide 2', 'Slide of Ann'));
  const mine = ann.text;
  talk.send(ann);
  const text = DECK.replace(SLIDE, '').replace('Slide 2', 'Slide of Ann');
  talk.receive(ann);
  assert.equal(ann.text, text);
  assert.equal(talk.settle(), text);
  assert.deepEqual(ann.asides, [{ base: DECK, mine }]);
  assert.deepEqual(ben.asides, []);
});

test('a change that conflicts with an earlier one is void on every device, and its edits are not sent again', () => {
  const talk = new Talk(DECK, 'ann', 'ben', 'cy');
  const [ann, ben] = talk.devices;
  edit(ann, DECK.replace('Words of slide 0', 'Words of Ann'));
  edit(ben, DECK.replace('Words of slide 0', 'Words of Ben'));
  talk.send(ann);
  talk.send(ben);
  assert.equal(talk.settle(), DECK.replace('Words of slide 0', 'Words of Ann'));
  assert.equal(talk.stored.length, 2);
  assert.equal(ben.asides.length, 1);
  assert.ok(ben.asides[0].mine.includes('Words of Ben'));
});

const replaced = (text, word, by) => [{ start: text.indexOf(word), end: text.indexOf(word) + word.length, text: by }];
const WORD = '<p>Words of a slide.</p>';

for (const isSent of [false, true])
  for (const [what, word, by, at, letters, isLast] of [
    ['replaced', 'slide', 'page', 'slide', 's', true],
    ['removed', ' slide', '', 'slide', 's', true],
    ['replaced', 'slide', 'page', 'a ', 'land', true],
    ['replaced in part', 'sli', 'gli', 'sli', 'ci', true],
  ])
    test(`letters that go on a word are not joined to another word when it is ${what}: ${letters}, ${isSent ? 'sent' : 'unsent'}`, () => {
      for (const isFirst of [true, false]) {
        const talk = new Talk(WORD, 'ann', 'ben');
        const [ann, ben] = talk.devices;
        const start = WORD.indexOf(at) + at.length;
        ann.change([{ start, end: start, text: letters }]);
        ben.change(replaced(WORD, word, by));
        const mine = [ann, ben].map(({ text }) => text);
        if (isFirst) talk.send(ann);
        talk.send(ben);
        if (isSent && !isFirst) talk.send(ann);
        assert.equal(talk.settle(), mine[isFirst ? 0 : 1]);
        assert.deepEqual(
          talk.devices.map(({ asides }) => asides),
          isFirst ? [[], [{ base: WORD, mine: mine[1] }]] : [[{ base: WORD, mine: mine[0] }], []],
        );
      }
    });

test('letters beside a word that another person replaced are in the talk when they go on the next word', () => {
  for (const isFirst of [true, false]) {
    const talk = new Talk(WORD, 'ann', 'ben');
    const [ann, ben] = talk.devices;
    const start = WORD.indexOf('slide');
    ann.change([{ start, end: start, text: 'land' }]);
    ben.change(replaced(WORD, 'of a ', 'on one '));
    for (const device of isFirst ? [ann, ben] : [ben, ann]) talk.send(device);
    assert.equal(talk.settle(), '<p>Words on one landslide.</p>');
    for (const { asides } of talk.devices) assert.deepEqual(asides, []);
  }
});

test('the letters of a device that was far behind are not joined to the word of another person', () => {
  const ann = new Device('ann', new Order('<p>Words of slide 0 cap.</p>', 0));
  const at = ann.text.indexOf('.</p>');
  ann.change([{ start: at, end: at, text: 'qzj' }]);
  const mine = ann.text;
  const server = '<p>Words bah of slide 5 yas.</p>';
  ann.moveTo(new Order(server, 900), false, false);
  assert.equal(ann.text, server);
  assert.deepEqual(ann.asides, [{ base: '<p>Words of slide 0 cap.</p>', mine }]);
});

const ORBITS = [
  '<h2>Orbits</h2>\n<p>The orbit of a halo family is stable for a long time.</p>\n',
  '<h2>Ships</h2>\n<p>The fuel of the probe is used in a few days.</p>\n',
];

test('a word that a device wrote while it was far behind is not put into a word that another person has finished', () => {
  const base = '<p>The long table near this point has a cap and a dax.</p>';
  for (const [at, word, server] of [
    [' and a', ' hadron', base.replace('cap and', 'capital band')],
    ['dax', 'hadron ', base.replace('a dax', 'an orbitdax')],
  ]) {
    const ann = new Device('ann', new Order(base, 0));
    typed(ann, at, word);
    const mine = ann.text;
    ann.moveTo(new Order(server, 2000), false, false);
    const words = ann.text.match(/[a-z]+/gi);
    const isHeld = ann.asides.some((aside) => aside.mine === mine);
    assert.ok(words.includes('hadron') || isHeld, ann.text);
    assert.deepEqual(
      words.filter((one) => one !== 'hadron'),
      server.match(/[a-z]+/gi),
    );
  }
});

test('an edit of a device that was far behind is set aside when its line has become a line of another slide', () => {
  const ann = new Device('ann', new Order(`<body>\n${ORBITS[0]}</body>\n`, 0));
  const { text } = ann;
  const at = text.indexOf(' stable');
  ann.change([{ start: at, end: at, text: ' quite' }]);
  const mine = ann.text;
  const server = `<body>\n${ORBITS[1]}</body>\n`;
  const patches = ann.moveTo(new Order(server, 900), false, false);
  assert.equal(apply(mine, patches), server);
  assert.equal(ann.text, server);
  assert.deepEqual(ann.asides, [{ base: text, mine }]);
});

test('a word at the end of a slide that was removed is not put into the slide before it', () => {
  const slides = ORBITS.map((lines) => `<section>\n${lines}</section>\n`);
  const ann = new Device('ann', new Order(slides.join(''), 0));
  const { text } = ann;
  const at = text.lastIndexOf('.</p>');
  ann.change([{ start: at, end: at, text: ' today' }]);
  const mine = ann.text;
  const server = slides[0].replace('The orbit', 'The next orbit').replace('a long time.', 'a long time and far more than one year.');
  ann.moveTo(new Order(server, 900), false, false);
  assert.equal(ann.text, server);
  assert.deepEqual(ann.asides, [{ base: text, mine }]);
});

test('an edit of a device that was far behind stays in its line when most of the words are still there', () => {
  const ann = new Device('ann', new Order(ORBITS.join(''), 0));
  const at = ann.text.indexOf(' stable');
  ann.change([{ start: at, end: at, text: ' quite' }]);
  const server = ORBITS.join('').replace('a halo family', 'this family').replace('a long time', '900 days');
  ann.moveTo(new Order(server, 900), false, false);
  assert.equal(ann.text, server.replace(' stable', ' quite stable'));
  assert.deepEqual(ann.asides, []);
});

test('a text is set aside once when several of its edits conflict with what was received', () => {
  const talk = new Talk(DECK, 'ann', 'ben');
  const [ann, ben] = talk.devices;
  for (const i of [0, 1, 2]) {
    edit(ann, ann.text.replace(`Words of slide ${i}`, `Words of Ann ${i}`));
    edit(ben, ben.text.replace(`Words of slide ${i}`, `Words of Ben ${i}`));
    talk.send(ben);
    talk.receive(ben);
  }
  const mine = ann.text;
  talk.receive(ann);
  assert.equal(ann.text, ben.text);
  assert.deepEqual(ann.asides, [{ base: DECK, mine }]);
});

test('nothing is set aside when two people make the same edit, or remove words of a slide that is gone', () => {
  const talk = new Talk(DECK, 'ann', 'ben');
  const [ann, ben] = talk.devices;
  for (const device of talk.devices) edit(device, device.text.replace('Words of slide 1', 'The same words'));
  edit(ben, ben.text.replace(SLIDE, ''));
  talk.send(ben);
  edit(ann, ann.text.replace('Words of slide 0', ''));
  assert.equal(talk.settle(), DECK.replace(SLIDE, '').replace('Words of slide 1', 'The same words'));
  for (const { asides } of talk.devices) assert.deepEqual(asides, []);
});

const moved = (text, slide, to) => {
  const start = text.indexOf('<section>', text.indexOf(`<h2>Slide ${slide}</h2>`) - 15);
  const end = text.indexOf('</section>\n', start) + '</section>\n'.length;
  const left = text.slice(0, start) + text.slice(end);
  const at = to === undefined ? left.indexOf('</body>') : left.indexOf('<section>', left.indexOf(`<h2>Slide ${to}</h2>`) - 15);
  return left.slice(0, at) + text.slice(start, end) + left.slice(at);
};

for (const [what, theirs, mine, text] of [
  [
    'another person wrote in it',
    (deck) => deck.replace('Words of slide 1', 'Words of Ben'),
    (deck) => moved(deck, 1),
    (deck) => deck.replace('Words of slide 1', 'Words of Ben'),
  ],
  [
    'another person wrote in it and the slide was edited after the move',
    (deck) => deck.replace('Words of slide 1', 'Words of Ben'),
    (deck) => moved(deck, 1).replace('Words of slide 1', 'Words of Ann'),
    (deck) => deck.replace('Words of slide 1', 'Words of Ben'),
  ],
  ['another person moved it', (deck) => moved(deck, 0, 3), (deck) => moved(deck, 0), (deck) => moved(deck, 0, 3)],
  [
    'its new place was removed',
    (deck) => deck.replace(/<p>Words of slide 2.*\n/, ''),
    (deck) => deck.replace('Slide 3', '').replace('of slide 2', 'of Slide 3 slide 2'),
    (deck) => deck.replace(/<p>Words of slide 2.*\n/, ''),
  ],
])
  test(`a slide or a word that was moved is in the talk once when ${what}`, () => {
    const talk = new Talk(DECK, 'ann', 'ben');
    const [ann, ben] = talk.devices;
    edit(ben, theirs(DECK));
    talk.send(ben);
    edit(ann, mine(DECK));
    talk.send(ann);
    assert.equal(talk.settle(), text(DECK));
    assert.deepEqual(ann.asides, [{ base: DECK, mine: mine(DECK) }]);
  });

const typed = (device, before, text) => {
  const at = device.text.indexOf(before);
  device.change([{ start: at, end: at, text }]);
};
const slideOf = (text, i) => {
  const start = text.lastIndexOf('<section>', text.indexOf(`<h2>Slide ${i}</h2>`));
  return { start, end: text.indexOf('</section>\n', start) + '</section>\n'.length };
};
const toEnd = (device, i) => {
  const { text } = device;
  const { start, end } = slideOf(text, i);
  const at = text.indexOf('</body>');
  device.change([
    { start, end, text: '' },
    { start: at, end: at, text: text.slice(start, end) },
  ]);
};
const titles = (text) => [...text.matchAll(/<h2>Slide (\d)/g)].map(([, i]) => i).join('');

for (const way of ['received', 'loaded'])
  for (const isSent of [false, true])
    for (const [what, lines] of [
      ['as long as', ''],
      ['longer than', '  <p>Far more words than the other one.</p>\n  <p>And one more line of them.</p>\n'],
    ])
      test(`two slides that were moved before they were sent are in the talk once, the second ${what} the first, ${way}, ${isSent ? 'sent' : 'unsent'}`, () => {
        const deck = DECK.replace('  <p>Words of slide 2.</p>\n', `$&${lines}`);
        const talk = new Talk(deck, 'ann', 'ben');
        const [ann, ben] = talk.devices;
        toEnd(ann, 0);
        toEnd(ann, 2);
        const mine = ann.text;
        edit(ben, deck.replace('Words of slide 0', 'Words of Ben'));
        talk.send(ben);
        if (isSent) talk.send(ann);
        if (way === 'loaded') ann.moveTo(talk.order(), false, false);
        const expected = new Device('cy', new Order(deck.replace('Words of slide 0', 'Words of Ben'), 0));
        toEnd(expected, 2);
        assert.equal(titles(expected.text), '0132');
        assert.equal(talk.settle(), expected.text);
        assert.deepEqual(ann.asides, [{ base: deck, mine }]);
      });

for (const isSent of [false, true])
  test(`a change is set aside whole, with what was written in it later, and the changes around it are in the talk, ${isSent ? 'sent' : 'unsent'}`, () => {
    const talk = new Talk(DECK, 'ann', 'ben');
    const [ann, ben] = talk.devices;
    typed(ann, '0</h2>', 'first ');
    edit(ann, ann.text.replaceAll('Words of', 'Lines of'));
    typed(ann, '3</h2>', 'last ');
    typed(ann, 's of slide 2', 'z');
    const mine = ann.text;
    edit(ben, DECK.replace('Words of slide 1', 'Nothing in slide 1'));
    talk.send(ben);
    if (isSent) talk.send(ann);
    assert.equal(talk.settle(), DECK.replace('Words of slide 1', 'Nothing in slide 1').replace('0</h2>', 'first 0</h2>').replace('3</h2>', 'last 3</h2>'));
    assert.deepEqual(ann.asides, [{ base: DECK, mine }]);
  });

test('the steps of a sent change are kept while other changes arrive, and nothing is missing when it is taken back', () => {
  for (const isConflict of [false, true]) {
    const talk = new Talk(DECK, 'ann', 'ben');
    const [ann, ben] = talk.devices;
    const at = DECK.indexOf('Words of slide 1');
    const insert = (start, text) => ({ start, end: start, text });
    ann.change([{ start: at, end: at + 5, text: 'Letters' }, insert(DECK.indexOf('Slide 2'), 'second ')]);
    ann.change([{ start: at, end: at + 7, text: 'Words' }, insert(ann.text.indexOf('Slide 3'), 'third ')]);
    typed(ann, 'Slide 0', 'first ');
    const { steps } = ann.takeOff();
    assert.equal(steps.length, 3);
    edit(ben, isConflict ? DECK.replace('Words of slide 1', 'Lines of slide 1') : `<!doctype html>\n${DECK}`);
    talk.send(ben);
    talk.receive(ann);
    assert.equal(ann.flight.steps.length, isConflict ? 1 : 3);
    ann.recall();
    const expected = ben.text.replace('Slide 2', 'second Slide 2').replace('Slide 3', 'third Slide 3').replace('Slide 0', 'first Slide 0');
    assert.equal(talk.settle(), expected);
    assert.deepEqual(ann.asides, []);
  }
});

test('letters that are typed after each other are one unsent change, and other changes stay apart', () => {
  const ann = new Device('ann', new Order(DECK, 0));
  for (const at of ['.</p>\n</section>\n</body>', '</h2>']) for (const letter of ' and some more') typed(ann, at, letter);
  assert.equal(ann.takeOff().steps.length, 2);
  const { start, end } = slideOf(ann.text, 2);
  for (let i = end; i > start; i--) ann.change([{ start: i - 1, end: i, text: '' }]);
  toEnd(ann, 1);
  ann.recall();
  assert.equal(ann.takeOff().steps.length, 4);
  ann.recall();
  const [first, last] = [ann.text.indexOf('Slide'), ann.text.lastIndexOf('Slide')];
  ann.change([first, last].map((start) => ({ start, end: start, text: 'The ' })));
  for (const letter of 'new ') typed(ann, ann.text.slice(ann.text.lastIndexOf('Slide')), letter);
  assert.equal(ann.takeOff().steps.length, 5);
});

test('a word that is typed again as it was is no change', () => {
  const talk = new Talk(DECK, 'ann', 'ben');
  const [ann, ben] = talk.devices;
  const start = DECK.indexOf('Words of slide 1');
  ann.change([{ start, end: start + 6, text: 'Words ' }]);
  assert.equal(ann.isUnsent, false);
  ann.change([{ start, end: start + 6, text: '' }]);
  for (const letter of 'Words ') typed(ann, 'of slide 1', letter);
  assert.equal(ann.isUnsent, false);
  typed(ann, 'Slide 0', 'The first ');
  talk.send(ann);
  const at = ann.text.indexOf('Words of slide 1');
  ann.change([{ start: at, end: at + 6, text: '' }]);
  for (const letter of 'Words ') typed(ann, 'of slide 1', letter);
  talk.receive(ann);
  assert.equal(ann.isUnsent, false);
  const before = ann.text;
  toEnd(ann, 1);
  edit(ann, before);
  talk.send(ann);
  assert.equal(talk.stored.length, 1);
  edit(ben, DECK.replace('Words of slide 1', 'Nothing in slide 1'));
  assert.equal(talk.settle(), DECK.replace('Words of slide 1', 'Nothing in slide 1').replace('Slide 0', 'The first Slide 0'));
  assert.deepEqual(ann.asides, []);
});

test('half a character is not sent, and the edits after it are in the talk', () => {
  const talk = new Talk('<p>The surface 😀.</p>', 'ann', 'ben');
  const [ann] = talk.devices;
  const at = ann.text.indexOf('😀');
  ann.change([{ start: at, end: at, text: 'of it \uD83D' }]);
  talk.settle();
  const low = ann.text.indexOf('😀') + 1;
  ann.change([{ start: low, end: low + 1, text: '\uDE01' }]);
  typed(ann, '.</p>', ' today');
  assert.equal(talk.settle(), '<p>The surface of it �😁 today.</p>');
  ann.change([{ start: low - 1, end: low, text: '' }]);
  assert.equal(talk.settle(), '<p>The surface of it �� today.</p>');
  for (const { asides } of talk.devices) assert.deepEqual(asides, []);
});

test('an own change that no device can apply is set aside, is not sent again, and the later edits are in the talk', () => {
  const talk = new Talk(DECK, 'ann', 'ben');
  const [ann] = talk.devices;
  edit(ann, DECK.replace('Words of slide 0', 'Words of Ann'));
  talk.send(ann);
  typed(ann, '3</h2>', 'last ');
  const mine = ann.text;
  talk.stored[0].content = null;
  assert.equal(talk.settle(), DECK.replace('3</h2>', 'last 3</h2>'));
  assert.equal(talk.stored.length, 2);
  assert.deepEqual(ann.asides, [{ base: DECK, mine }]);
});

const restored = ({ client, order, flight, buffer }, change = () => {}) => {
  const copy = new Device(client, new Order(order.text, order.n, order.folded()));
  Object.assign(copy, structuredClone({ flight, buffer }));
  for (const patches of [flight?.now ?? [], ...buffer]) copy.page.change(patches);
  change(copy);
  return copy;
};

for (const isReceivedFirst of [false, true])
  test(`a device that was started from an older state is another device after a later change of it was received, and ${isReceivedFirst ? 'sends what is typed afterwards' : 'sets aside what was typed before'}`, () => {
    const talk = new Talk(DECK, 'ann', 'ben');
    const [ann, ben] = talk.devices;
    typed(ann, '0</h2>', 'early ');
    talk.settle();
    const later = restored(ann);
    typed(ann, '1</h2>', 'alpha ');
    const text = talk.settle();
    talk.devices[0] = later;
    if (isReceivedFirst) talk.receive(later);
    const base = later.text;
    typed(later, '2</h2>', 'beta ');
    const mine = later.text;
    talk.send(later);
    assert.equal(talk.settle(), isReceivedFirst ? text.replace('2</h2>', 'beta 2</h2>') : text);
    assert.deepEqual(later.asides, isReceivedFirst ? [] : [{ base, mine }]);
    assert.notEqual(later.client, 'ann');
    typed(later, '3</h2>', 'gamma ');
    assert.equal(talk.settle().split('gamma 3').length, 2);
    assert.deepEqual([later.asides.length, ben.asides], [isReceivedFirst ? 0 : 1, []]);
  });

test('a change in a conflict is under way until it is received, and the edits after it are in the talk once', () => {
  const talk = new Talk(DECK, 'ann', 'ben');
  const [ann, ben] = talk.devices;
  edit(ben, DECK.replace('Words of slide 0', 'Words of Ben'));
  talk.send(ben);
  edit(ann, DECK.replace('Words of slide 0', 'Words of Ann'));
  typed(ann, '1</h2>', 'alpha ');
  talk.send(ann);
  const { seq } = ann.flight;
  talk.receive(ann, 1);
  typed(ann, '2</h2>', 'beta ');
  assert.equal(ann.takeOff().seq, seq);
  const text = DECK.replace('Words of slide 0', 'Words of Ben').replace('1</h2>', 'alpha 1</h2>').replace('2</h2>', 'beta 2</h2>');
  assert.equal(ann.text, text);
  assert.equal(talk.settle(), text);
  assert.deepEqual([ann.client, ann.asides.length, talk.stored.length], ['ann', 1, 3]);
});

for (const isSent of [false, true])
  for (const way of ['received', 'loaded', 'loaded from a fold'])
    test(`a change of a saved state that was stored before a later one of this device is in the talk once, ${way}, ${isSent ? 'sent' : 'unsent'}`, () => {
      const talk = new Talk(DECK, 'ann', 'ben');
      const [ann] = talk.devices;
      typed(ann, '1</h2>', 'alpha ');
      ann.takeOff();
      const later = restored(ann);
      talk.settle();
      typed(ann, '2</h2>', 'beta ');
      const text = talk.settle();
      if (isSent) talk.send(later);
      if (way === 'loaded') later.moveTo(new Order(DECK, 0), false, true);
      if (way === 'loaded from a fold') later.moveTo(new Order(text, 2, talk.order().folded()), false, false);
      talk.devices[0] = later;
      assert.equal(talk.settle(), text);
      assert.equal(talk.stored.length, 2);
    });

test('a change that was never stored is sent after the device was far behind, also when the one before it was void', () => {
  const ann = new Device('ann', new Order(DECK, 5, { applied: [['ann', 7, false]] }));
  typed(ann, '1</h2>', 'alpha ');
  ann.takeOff();
  ann.moveTo(new Order(DECK.replace('Slide 3', 'The last slide'), 2000, { applied: [['ann', 7, false]] }), false, false);
  assert.equal(ann.text, DECK.replace('1</h2>', 'alpha 1</h2>').replace('Slide 3', 'The last slide'));
  assert.equal(ann.isUnsent, true);
  assert.deepEqual(ann.asides, []);
});

test('an edit that was undone before it was sent is not sent', () => {
  const talk = new Talk(DECK, 'ann');
  const [ann] = talk.devices;
  edit(ann, DECK.replace(SLIDE, ''));
  edit(ann, DECK);
  talk.settle();
  assert.equal(talk.stored.length, 0);
});

test('a change from a device with another text is void on every device that knows it, and is noticed', () => {
  const order = new Order(DECK, 0);
  const at = DECK.indexOf('.</p>');
  const change = (n, sum) => ({ n, base: n - 1, client: `c${n}`, seq: 1, content: { sum, patches: [{ start: at, end: at, text: ` w${n}` }] } });
  order.follow([change(1, order.sumFor(0))], 1);
  assert.equal(order.isDoubted, false);
  order.follow([change(2, '0-00000000')], 2);
  assert.equal(order.isDoubted, true);
  assert.equal(order.text, DECK.replace('.</p>', ' w1.</p>'));
});

test('a change with places outside of the text, or with patches that overlap, is void', () => {
  const text = 'ab '.repeat(5000);
  const patches = Array.from({ length: 2100 }, (_, i) => ({ start: 3 * i, end: 3 * i + 1, text: 'c' }));
  for (const [change, isVoid] of [
    [patches, false],
    [patches.map((patch, i) => (i === 2000 ? { ...patch, start: patch.start - 3 } : patch)), true],
    [[{ start: text.length, end: text.length + 1, text: '' }], true],
  ]) {
    const order = new Order(text, 0);
    order.follow([{ n: 1, base: 0, client: 'ann', seq: 1, content: { patches: change } }], 1);
    assert.deepEqual(order.table(), [['ann', 1, isVoid]]);
  }
});

test('the text of a fold that was written at an earlier number is checked', () => {
  const order = new Order(DECK, 60);
  const texts = new Map();
  for (let n = 61; n <= 200; n++) {
    order.follow([{ n, base: n - 1, client: 'ann', seq: n, content: { patches: [{ start: 7, end: 7, text: `${n} ` }] } }], n);
    texts.set(n, order.text);
  }
  assert.equal(order.sumAt(200), checksum(texts.get(200)));
  assert.equal(order.sumAt(195), checksum(texts.get(195)));
  assert.equal(order.sumAt(150), null);
  assert.equal(order.sumFor(200), checksum(texts.get(192)));
});

test('a device that was far behind takes the text of the server over, and its unsent edits are kept where they do not conflict', () => {
  const ann = new Device('ann', new Order(DECK, 0));
  edit(ann, ann.text.replace('Words of slide 0', 'Words of Ann'));
  edit(ann, ann.text.replace('Slide 1', 'Slide of Ann'));
  const mine = ann.text;
  const server = DECK.replace(SLIDE, '').replace('Slide 3', 'The last slide');
  const before = ann.text;
  const patches = ann.moveTo(new Order(server, 900), false, false);
  assert.equal(ann.text, server.replace('Slide 1', 'Slide of Ann'));
  assert.equal(apply(before, patches), ann.text);
  assert.deepEqual(ann.asides, [{ base: DECK, mine }]);
});

for (const [fate, applied, open, text] of [
  ['stored', [['ann', 1, false]], false, 'Words of Ann by slide 0'],
  ['stored and is still known', [['ann', 1, false]], true, 'Words of Ann by slide 0'],
  ['void', [['ann', 1, true]], false, 'Words of slide 0'],
  ['never stored', [], false, 'Words of slide 0'],
  ['perhaps still stored', [], true, 'Words of slide 0'],
  ['perhaps still stored after an earlier one', [['ann', 0, false]], true, 'Words of slide 0'],
])
  test(`a flight that was ${fate} is in the text once after the talk was loaded again`, () => {
    const ann = new Device('ann', new Order(DECK, 5, { applied: fate.endsWith('earlier one') ? applied : [] }));
    typed(ann, 'slide 0', 'Ann by ');
    const flight = ann.takeOff();
    for (const one of applied) if (one[1] === 1) one[1] = flight.seq;
    edit(ann, ann.text.replace('Slide 1', 'Slide of Ann'));
    const isOpen = fate.startsWith('perhaps');
    const title = isOpen ? 'Slide 3' : 'The last slide';
    const server = new Order(DECK.replace('Words of slide 0', text).replace('Slide 3', title), 5, { applied });
    ann.moveTo(server, false, open);
    assert.equal(ann.text, DECK.replace('slide 0', 'Ann by slide 0').replace('Slide 1', 'Slide of Ann').replace('Slide 3', title));
    assert.equal(ann.flight?.seq, isOpen ? flight.seq : undefined);
    const next = ann.takeOff();
    assert.deepEqual([next.seq === flight.seq, next.answer], [isOpen, null]);
    assert.equal(
      next.patches.some((patch) => patch.text.includes('Ann') && patch.start < DECK.indexOf('Slide 1')),
      !fate.startsWith('stored'),
    );
  });

for (const isSent of [false, true])
  test(`everything that is unsent is set aside when a later change of this device is in the loaded talk, ${isSent ? 'with' : 'without'} a change under way`, () => {
    const ann = new Device('ann', new Order(DECK, 5, { applied: [['ann', 1, false]] }));
    typed(ann, 'slide 0', 'Ann by ');
    if (isSent) ann.takeOff();
    typed(ann, '1</h2>', 'alpha ');
    const mine = ann.text;
    const text = DECK.replace('3</h2>', 'later 3</h2>');
    ann.moveTo(new Order(text, 9, { applied: [['ann', 3, false]] }), false, false);
    assert.deepEqual([ann.text, ann.isUnsent, ann.asides], [text, false, [{ base: DECK, mine }]]);
    assert.notEqual(ann.client, 'ann');
  });

test('a flight is taken back with its steps when an older copy of the server was put back', () => {
  const ann = new Device('ann', new Order(DECK, 5));
  typed(ann, 'Slide 0', 'The first ');
  typed(ann, 'Slide 3', 'The last ');
  ann.takeOff().answer = 7;
  ann.follow([{ n: 6, client: 'ben', seq: 1, base: 5, content: { patches: [{ start: 0, end: 0, text: '<!doctype html>' }] } }], 6);
  ann.moveTo(new Order(DECK, 5), true, false);
  assert.equal(ann.text, DECK.replace('Slide 0', 'The first Slide 0').replace('Slide 3', 'The last Slide 3'));
  const { answer, steps, patches } = ann.takeOff();
  assert.deepEqual([answer, steps.length], [null, 2]);
  assert.equal(apply(DECK, patches), ann.text);
});

test('a flight is sent again after an older copy of the server was put back, when its table has an earlier change of this device', () => {
  const ann = new Device('ann', new Order(DECK, 9, { applied: [['ann', 8, false]] }));
  typed(ann, 'slide 0', 'Ann by ');
  ann.takeOff();
  ann.moveTo(new Order(DECK, 5, { applied: [['ann', 3, false]] }), true, false);
  assert.equal(ann.text, DECK.replace('slide 0', 'Ann by slide 0'));
  assert.equal(ann.takeOff().patches.length, 1);
  assert.deepEqual(ann.asides, []);
});

test('a flight whose fate is not known any more is not sent again, and its text is set aside', () => {
  const ann = new Device('ann', new Order(DECK, 5));
  edit(ann, ann.text.replace('Words of slide 0', 'Words of Ann'));
  ann.takeOff();
  const others = Array.from({ length: 1000 }, (_, i) => [`c${i}`, 1, false]);
  const mine = ann.text;
  ann.moveTo(new Order(DECK, 900, { applied: others }), false, false);
  assert.equal(ann.text, DECK);
  assert.equal(ann.isUnsent, false);
  assert.deepEqual(ann.asides, [{ base: DECK, mine }]);
});

test('nothing is set aside when a copy of the server with the same text was put back', () => {
  const ann = new Device('ann', new Order(DECK, 9));
  assert.deepEqual(ann.moveTo(new Order(DECK, 5), true, false), []);
  assert.deepEqual(ann.asides, []);
});

test('an edit is sent again when its change is void without a conflict', () => {
  const talk = new Talk(DECK, 'ann', 'ben');
  const [ann] = talk.devices;
  edit(ann, DECK.replace('Words of slide 0', 'Words of Ann'));
  talk.send(ann);
  talk.stored[0].content.sum = '0-00000000';
  talk.receive(ann);
  assert.equal(talk.order().text, DECK);
  assert.equal(ann.flight, null);
  assert.equal(talk.settle(), DECK.replace('Words of slide 0', 'Words of Ann'));
  for (const { asides } of talk.devices) assert.deepEqual(asides, []);
});

test('a change with more than 2000 patches or a million letters is sent whole', () => {
  const text = 'ab '.repeat(5000);
  const talk = new Talk(text, 'ann', 'ben');
  const [ann] = talk.devices;
  ann.change(Array.from({ length: 5000 }, (_, i) => ({ start: 3 * i, end: 3 * i + 1, text: 'c' })));
  talk.send(ann);
  typed(ann, 'cb', 'long '.repeat(300_000));
  talk.settle();
  assert.deepEqual(
    talk.stored.map(({ content: { patches } }) => patches.length),
    [5000, 1],
  );
  assert.equal(ann.text, 'long '.repeat(300_000) + 'cb '.repeat(5000));
});

test('an order keeps the last 1000 changes and the last change of 1000 devices', () => {
  const order = new Order('', 0);
  const change = (n, base = n - 1) => ({ n, base, client: `c${n}`, seq: 1, content: { patches: [{ start: 0, end: 0, text: 'a' }] } });
  for (let n = 1; n <= 1500; n++) order.follow([change(n)], n);
  assert.deepEqual([order.table().length, order.table()[0][0]], [1000, 'c501']);
  assert.equal(order.place(change(1501, 500)).length, 1);
  assert.equal(order.place(change(1501, 499)), null);
});

test('random edits and moves of three devices give one text, in which each edit and each slide is there once or is set aside', () => {
  for (let seed = 0; seed < 300; seed++) {
    const r = random(seed);
    const talk = new Talk(DECK, 'ann', 'ben', 'cy');
    const words = [];
    const removed = [];
    for (let i = 0; i < 40; i++) {
      const who = r.int(3);
      const device = talk.devices[who];
      const { text } = device;
      const slides = [...titles(text)];
      if (!slides.length) break;
      const slide = slides[r.int(slides.length)];
      const { start, end } = slideOf(text, slide);
      if (r.chance(0.07) && slides.length > 1) {
        removed.push({ slide, text: text.slice(start, end) });
        device.change([{ start, end, text: '' }]);
      } else if (r.chance(0.2)) toEnd(device, slide);
      else {
        words.push({ who, word: `w${i}x` });
        const at = text.indexOf('.</p>', start);
        device.change([{ start: at, end: at, text: ` w${i}x` }]);
      }
      for (const one of talk.devices) {
        if (r.chance(0.4)) talk.send(one);
        if (r.chance(0.4)) talk.receive(one, one.order.n + r.int(talk.stored.length - one.order.n + 1));
      }
    }
    const text = talk.settle();
    assert.match(text, /^<body>\n(<section>\n  <h2>Slide \d<\/h2>\n  <p>Words[^<]*<\/p>\n<\/section>\n)*<\/body>\n$/, `talk ${seed}`);
    const last = titles(text);
    assert.equal(new Set(last).size, last.length, `talk ${seed}: ${last}`);
    for (const slide of '0123') assert.ok(last.includes(slide) || removed.some((one) => one.slide === slide), `talk ${seed}: slide ${slide} of ${last}`);
    for (const { who, word } of words) {
      const times = text.split(word).length - 1;
      const kept = [...removed.map(({ text }) => text), ...talk.devices[who].asides.map(({ mine }) => mine)];
      assert.ok(times === 1 || (!times && kept.some((one) => one.includes(word))), `talk ${seed}: ${word} is there ${times} times`);
    }
  }
});

test('the patches of 300 received changes are composed to one patch list for the page', () => {
  const talk = new Talk(DECK, 'ann', 'ben');
  const [ann, ben] = talk.devices;
  for (let i = 0; i < 300; i++) {
    const at = ann.text.indexOf('.</p>');
    ann.change([{ start: at, end: at, text: 'a' }]);
    talk.send(ann);
    talk.receive(ann);
  }
  const patches = ben.follow(talk.stored, 300);
  assert.deepEqual(patches, [{ start: DECK.indexOf('.</p>'), end: DECK.indexOf('.</p>'), text: 'a'.repeat(300) }]);
  assert.deepEqual(diff(DECK, ben.text), patches);
});
