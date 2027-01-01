import assert from 'node:assert/strict';
import test from 'node:test';
import { apply, checksum, diff, shiftOffset, valid } from '../src/session/patch.ts';
import { Device } from '../src/sync/device.ts';
import { Order } from '../src/sync/order.ts';
import { compose, composed, parted, wordDiff } from '../src/sync/patches.ts';
import { random } from './helpers/devices.mjs';

const DECK = `<body>\n${Array.from({ length: 4 }, (_, i) => `<section>\n  <h2>Slide ${i}</h2>\n  <p>Words of slide ${i}.</p>\n</section>\n`).join('')}</body>\n`;
const SLIDE = DECK.slice(DECK.indexOf('<section>'), DECK.indexOf('</section>') + '</section>\n'.length);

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
  send(device, letters) {
    const flight = device.takeOff(letters);
    if (!flight || flight.answer) return;
    flight.answer = 'stored';
    const { client } = device;
    this.stored.push({
      n: this.stored.length + 1,
      base: flight.base,
      client,
      seq: flight.seq,
      content: { patches: flight.patches, sum: device.order.sumFor(flight.base) },
    });
  }
  receive(device, to = this.stored.length) {
    const { text } = device;
    const patches = device.follow(this.stored.slice(device.order.n, to), to);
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
    const [first, rest] = parted(composed(lists), r.int(6));
    assert.equal(apply(apply(text, first), rest), now, JSON.stringify(lists));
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

test('the first part of a large edit does not cut a character in two', () => {
  assert.deepEqual(parted([{ start: 2, end: 4, text: 'a😀b' }], 2), [[{ start: 2, end: 4, text: 'a' }], [{ start: 3, end: 3, text: '😀b' }]]);
});

test('close unsent edits stay apart, so that the word of another person lands between them', () => {
  const talk = new Talk('<p>The halo is near the orb.</p>', 'ann', 'ben');
  const [ann, ben] = talk.devices;
  ben.edit(ben.text.replace('orb', 'orb today'));
  talk.send(ben);
  for (const letter of ['s']) ann.edit(ann.text.replace('halo ', `halo${letter} `));
  ann.edit(ann.text.replace('orb', 'orbi'));
  ann.edit(ann.text.replace('orbi', 'orbit'));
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
  ben.edit(DECK.replace(SLIDE, ''));
  talk.send(ben);
  ann.edit(DECK.replace('Words of slide 0', 'Words of Ann').replace('Slide 2', 'Slide of Ann'));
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
  ann.edit(DECK.replace('Words of slide 0', 'Words of Ann'));
  ben.edit(DECK.replace('Words of slide 0', 'Words of Ben'));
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
    ann.edit(ann.text.replace(`Words of slide ${i}`, `Words of Ann ${i}`));
    ben.edit(ben.text.replace(`Words of slide ${i}`, `Words of Ben ${i}`));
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
  for (const device of talk.devices) device.edit(device.text.replace('Words of slide 1', 'The same words'));
  ben.edit(ben.text.replace(SLIDE, ''));
  talk.send(ben);
  ann.edit(ann.text.replace('Words of slide 0', ''));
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
    ben.edit(theirs(DECK));
    talk.send(ben);
    ann.edit(mine(DECK));
    talk.send(ann);
    assert.equal(talk.settle(), text(DECK));
    assert.deepEqual(ann.asides, [{ base: DECK, mine: mine(DECK) }]);
  });

test('an edit that was undone before it was sent is not sent', () => {
  const talk = new Talk(DECK, 'ann');
  const [ann] = talk.devices;
  ann.edit(DECK.replace(SLIDE, ''));
  ann.edit(DECK);
  talk.settle();
  assert.equal(talk.stored.length, 0);
});

test('a text that was read earlier is saved without the removal of later edits, and a conflict is set aside', () => {
  const talk = new Talk(DECK, 'ann');
  const [ann] = talk.devices;
  ann.edit(DECK.replace('Words of slide 1', 'New words'));
  const now = ann.text;
  ann.edit(DECK.replace('Words of slide 2', 'Words of the agent'), DECK);
  assert.equal(ann.text, now.replace('Words of slide 2', 'Words of the agent'));
  const mine = DECK.replace('Words of slide 1', 'Other words').replace('Slide 3', 'The last slide');
  ann.edit(mine, DECK);
  assert.equal(ann.text, now.replace('Words of slide 2', 'Words of the agent').replace('Slide 3', 'The last slide'));
  assert.deepEqual(ann.asides, [{ base: DECK, mine }]);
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
  ann.edit(ann.text.replace('Words of slide 0', 'Words of Ann').replace('Slide 1', 'Slide of Ann'));
  const mine = ann.text;
  const server = DECK.replace(SLIDE, '').replace('Slide 3', 'The last slide');
  const before = ann.text;
  const patches = ann.moveTo(new Order(server, 900), false, false);
  assert.equal(ann.text, server.replace('Slide 1', 'Slide of Ann'));
  assert.equal(apply(before, patches), ann.text);
  assert.deepEqual(ann.asides, [{ base: DECK, mine }]);
});

for (const [fate, applied, open, text] of [
  ['stored', [['ann', 1, false]], false, 'Words of Ann'],
  ['void', [['ann', 1, true]], false, 'Words of slide 0'],
  ['never stored', [], false, 'Words of slide 0'],
  ['perhaps still stored', [], true, 'Words of slide 0'],
  ['perhaps still stored after an earlier one', [['ann', 0, false]], true, 'Words of slide 0'],
])
  test(`a flight that was ${fate} is in the text once after the talk was loaded again`, () => {
    const ann = new Device('ann', new Order(DECK, 5));
    ann.edit(ann.text.replace('Words of slide 0', 'Words of Ann'));
    const flight = ann.takeOff();
    ann.edit(ann.text.replace('Slide 1', 'Slide of Ann'));
    const server = new Order(DECK.replace('Words of slide 0', text).replace('Slide 3', 'The last slide'), 5, applied);
    ann.moveTo(server, false, open);
    assert.equal(ann.text, DECK.replace('Words of slide 0', 'Words of Ann').replace('Slide 1', 'Slide of Ann').replace('Slide 3', 'The last slide'));
    assert.equal(ann.flight?.seq, open ? flight.seq : undefined);
    const next = ann.takeOff();
    assert.equal(next.seq, open ? 1 : 2);
    assert.equal(
      next.patches.some((patch) => patch.text.includes('Ann') && patch.start < DECK.indexOf('Slide 1')),
      fate !== 'stored',
    );
  });

test('a flight whose fate is not known any more is not sent again, and its text is set aside', () => {
  const ann = new Device('ann', new Order(DECK, 5));
  ann.edit(ann.text.replace('Words of slide 0', 'Words of Ann'));
  ann.takeOff();
  const others = Array.from({ length: 1000 }, (_, i) => [`c${i}`, 1, false]);
  const mine = ann.text;
  ann.moveTo(new Order(DECK, 900, others), false, false);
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
  ann.edit(DECK.replace('Words of slide 0', 'Words of Ann'));
  talk.send(ann);
  talk.stored[0].content.sum = '0-00000000';
  talk.receive(ann);
  assert.equal(talk.order().text, DECK);
  assert.equal(ann.flight, null);
  assert.equal(talk.settle(), DECK.replace('Words of slide 0', 'Words of Ann'));
  for (const { asides } of talk.devices) assert.deepEqual(asides, []);
});

test('a change has at most 2000 patches, and the others are sent after it', () => {
  const text = 'ab '.repeat(2500);
  const talk = new Talk(text, 'ann', 'ben');
  const [ann] = talk.devices;
  ann.change(Array.from({ length: 2500 }, (_, i) => ({ start: 3 * i, end: 3 * i + 1, text: 'c' })));
  talk.send(ann);
  assert.equal(talk.stored[0].content.patches.length, 2000);
  assert.equal(talk.settle(), 'cb '.repeat(2500));
});

test('an order keeps the last 1000 changes and the last change of 1000 devices', () => {
  const order = new Order('', 0);
  const change = (n, base = n - 1) => ({ n, base, client: `c${n}`, seq: 1, content: { patches: [{ start: 0, end: 0, text: 'a' }] } });
  for (let n = 1; n <= 1500; n++) order.follow([change(n)], n);
  assert.deepEqual([order.table().length, order.table()[0][0]], [1000, 'c501']);
  assert.equal(order.place(change(1501, 500)).length, 1);
  assert.equal(order.place(change(1501, 499)), null);
});

test('random edits of three devices give one text, in which each edit is there once or is set aside', () => {
  for (let seed = 0; seed < 300; seed++) {
    const r = random(seed);
    const talk = new Talk(DECK, 'ann', 'ben', 'cy');
    const words = [];
    const removed = [];
    for (let i = 0; i < 40; i++) {
      const device = talk.devices[r.int(3)];
      const { text } = device;
      const places = [...text.matchAll(/\.<\/p>/g)].map(({ index }) => index);
      if (!places.length) break;
      if (r.chance(0.1) && places.length > 1) {
        const start = text.indexOf('<section>', r.int(text.lastIndexOf('<section>')));
        const end = text.indexOf('</section>\n', start) + '</section>\n'.length;
        removed.push(text.slice(start, end));
        device.edit(text.slice(0, start) + text.slice(end));
      } else {
        words.push(`w${i}x`);
        const at = places[r.int(places.length)];
        device.change([{ start: at, end: at, text: ` ${words.at(-1)}` }]);
      }
      for (const one of talk.devices) {
        if (r.chance(0.4)) talk.send(one, r.chance(0.2) ? 4 : undefined);
        if (r.chance(0.4)) talk.receive(one, one.order.n + r.int(talk.stored.length - one.order.n + 1));
      }
    }
    const text = talk.settle();
    assert.equal(
      text
        .replace(/<(h2|p)>[^<]*<\/\1>/g, '')
        .replace(/<[^>]*>/g, '')
        .trim(),
      '',
      `talk ${seed}`,
    );
    const asides = talk.devices.flatMap(({ asides }) => asides.map(({ mine }) => mine));
    for (const word of words) {
      const times = text.split(word).length - 1;
      assert.ok(times === 1 || (!times && [...removed, ...asides].some((one) => one.includes(word))), `talk ${seed}: ${word} is there ${times} times`);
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
