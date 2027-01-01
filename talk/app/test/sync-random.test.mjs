import assert from 'node:assert/strict';
import test from 'node:test';
import { diff, shiftOffset } from '../../src/session/patch.ts';
import { randomBytes, toBase64Url } from '../../src/sync/seal.ts';
import { random } from '../../test/helpers/devices.mjs';
import { code, heldFlushes, Kept, syncServer, through, until } from './helpers/sync.mjs';

const DEVICES = 3;
const ROUNDS = 6;
const LINES = [
  'The orbit of a halo family is stable near this point.',
  'Fuel was used by both probes during their first days.',
  'Each burn changes speed and heading at once.',
  'Stations on Earth measure range every hour.',
  'A lunar flyby bends any path toward home.',
  'Small errors grow with time unless corrected.',
];
const DECK = `<!doctype html>\n<body>\n${LINES.map((line, i) => `<section>\n  <h2>Slide ${i}</h2>\n  <p>${line}</p>\n</section>\n`).join('')}</body>\n`;
const LETTERS = 'abcdefghiklmnoprstuvwxy';
const wordOf = (i) => `${LETTERS[i % 23]}${LETTERS[Math.floor(i / 23) % 23]}${LETTERS[(i * 7) % 23]}qzj`;
const wordsIn = (text) => [...text.matchAll(/<(h2|p)>([^<]*)<\/\1>/g)].flatMap(([, , words]) => words.split(/[\s.]+/)).filter(Boolean);
const lettersOutside = (text) =>
  text
    .replace(/<(h2|p)>[^<]*<\/\1>/g, '')
    .replace(/<[^>]*>/g, '')
    .trim();
const slidesOf = (text) => [...text.matchAll(/<section>[^]*?<\/section>\n/g)].map(({ index, 0: slide }) => ({ start: index, end: index + slide.length }));
const headingAt = (text, at) => text.slice(text.lastIndexOf('<section>', at), at).match(/<h2>.*<\/h2>/)?.[0];
const without = (text, { start, end }) => text.slice(0, start) + text.slice(end);

class Connection {
  isCut = false;
  isReleased = false;
  held = null;
  faults = {};

  constructor(r) {
    this.r = r;
    this.fetch = async (url, init) => {
      const isLate = url.includes('&wait=') && r.chance(this.faults.late ?? 0);
      if (this.isLost()) throw new TypeError('fetch failed');
      const answer = await fetch(url, init);
      const body = await answer.arrayBuffer();
      if (isLate && !this.held && !this.isReleased)
        await new Promise((release) => {
          this.held = release;
          this.holding?.resolve();
        });
      if (this.isLost()) throw new TypeError('fetch failed');
      return new Response(body, answer);
    };
  }

  isLost() {
    return this.isCut || this.r.chance(this.faults.lost ?? 0);
  }

  async do(work) {
    this.holding = Promise.withResolvers();
    const done = work().catch((e) => assert.match(e.message, /fetch failed/));
    this.running = Promise.all([this.running, done]);
    await Promise.race([done, this.holding.promise]);
  }

  async release() {
    this.isReleased = true;
    this.held?.();
    this.held = null;
    await this.running;
    this.isReleased = false;
  }
}

class Person {
  words = [];
  now = null;

  constructor(kept, account, connection, r) {
    Object.assign(this, { kept, account, connection, r });
    kept.onPatches = (patches) => {
      if (this.now) this.now.caret = shiftOffset(this.now.caret, patches, false);
    };
  }

  get talk() {
    return this.kept.talk;
  }

  async restart() {
    const { account, connection, kept, r, talk } = this;
    const running = connection.do(() => (r.chance(0.5) ? talk.sync() : talk.receive()));
    await new Promise((next) => setTimeout(next, r.int(8)));
    connection.isCut = true;
    this.connection = new Connection(r);
    kept.restart(through(account, this.connection));
    await connection.release();
    await running;
  }

  insert(start, text) {
    this.kept.change([{ start, end: start, text }]);
  }

  type(word, letters) {
    const { now, r, talk } = this;
    if (now && talk.text.slice(now.caret - now.typed.text.length, now.caret) === now.typed.text) {
      const next = now.word.slice(now.typed.text.length, now.typed.text.length + letters);
      this.insert(now.caret, next);
      now.typed.text += next;
      now.caret += next.length;
      if (now.typed.text === now.word) this.now = null;
      return false;
    }
    const slides = slidesOf(talk.text);
    const { start, end } = slides[r.chance(0.7) ? 0 : r.int(slides.length)];
    const [from, to] = [talk.text.indexOf('<p>', start) + 3, talk.text.indexOf('</p>', start)];
    assert.ok(from < to && to < end);
    const spaces = [...talk.text.slice(from, to).matchAll(/ /g)].map(({ index }) => from + index);
    const place = r.chance(0.6) ? to - 1 : spaces[r.int(spaces.length)];
    const typed = { text: word.slice(0, Math.max(3, letters)), heading: headingAt(talk.text, place) };
    this.words.push(typed);
    this.insert(place, ` ${typed.text}`);
    this.now = typed.text === word ? null : { word, typed, caret: place + 1 + typed.text.length };
    return true;
  }

  removeSlide() {
    const slides = slidesOf(this.talk.text).filter(({ start, end }) => !this.talk.text.slice(start, end).includes('<h2>Slide 0</h2>'));
    if (slides.length < 2) return '';
    const slide = slides[this.r.int(slides.length)];
    const text = this.talk.text.slice(slide.start, slide.end);
    this.kept.change([{ start: slide.start, end: slide.end, text: '' }]);
    return text;
  }

  replaceWord(word) {
    const words = [...this.talk.text.matchAll(/<p>[^<]*<\/p>/g)].flatMap(({ index, 0: line }) =>
      [...line.matchAll(/\b\w*[a-z]{2,}(?=[ .])/g)].map((found) => ({ start: index + found.index, text: found[0] })),
    );
    if (!words.length) return '';
    const { start, text } = words[this.r.int(words.length)];
    this.words.push({ text: word, heading: headingAt(this.talk.text, start) });
    this.kept.change([{ start, end: start + text.length, text: word }]);
    return `<p>${text}</p>`;
  }

  moveSlide() {
    const { r, talk } = this;
    const slides = slidesOf(talk.text);
    if (slides.length < 2) return;
    const slide = slides[r.int(slides.length)];
    const left = without(talk.text, slide);
    const at = slidesOf(left)[r.int(slides.length - 1)].start;
    this.kept.change(diff(talk.text, left.slice(0, at) + talk.text.slice(slide.start, slide.end) + left.slice(at)));
  }
}

async function randomTalk(t, { server, disk, accounts }, seed, { conflicts = 0, putsBack = false, byLetter = true, restarts = 0 }) {
  const r = random(seed);
  const first = await accounts[0].create(DECK);
  for (const account of accounts.slice(1)) await first.share(account.id, 'editor', account.key.publicKey);
  const people = [];
  for (const [i, account] of accounts.entries()) {
    const connection = new Connection(random(100 * seed + i));
    const person = new Person(await Kept.open(through(account, connection), first.id), account, connection, r);
    person.talk.foldAfter = 10;
    people.push(person);
  }
  const each = (work) => Promise.all(people.map(work));
  const removed = [];
  let words = 0;
  const same = () => people.forEach(({ kept, talk }, i) => assert.ok(kept.page === talk.text, `talk ${seed}: the page of person ${i} has another text`));
  const write = () => {
    const person = people[r.int(DEVICES)];
    if (!r.chance(conflicts)) words += person.type(wordOf(words), byLetter ? 1 + r.int(3) : Infinity);
    else if (r.chance(0.3)) removed.push(person.removeSlide());
    else if (r.chance(0.4)) removed.push(person.replaceWord(wordOf(words++)));
    else person.moveSlide();
  };
  const endsBeforeTheFlush = async () => {
    await each(({ connection }) => connection.release());
    const copy = await server.copy();
    disk.hold();
    for (const { connection } of people) connection.faults = {};
    const running = people.flatMap(({ talk }) => [talk.send(), talk.receive(200)]).map((work) => work.catch((e) => assert.match(e.message, /fetch failed/)));
    if (people.some(({ talk }) => talk.unsent)) await until(() => disk.waiting.length);
    await new Promise((next) => setTimeout(next, 20));
    for (const { connection } of people) connection.isCut = true;
    disk.release();
    await Promise.all(running);
    await server.putBack(copy);
    for (const { connection } of people) connection.isCut = false;
  };
  const far = r.int(DEVICES);
  let older = null;
  for (let step = 0; step < 90; step++) {
    write();
    if (putsBack && step === 30) older = await server.copy();
    if (putsBack && step === 60) await server.putBack(older);
    if (!putsBack && step % 40 === 25) await endsBeforeTheFlush();
    for (const [i, person] of people.entries()) {
      person.connection.faults = { lost: 0.08, late: 0.15 };
      if (restarts && r.chance(restarts)) await person.restart();
      const { connection, talk } = person;
      if (i === far && step > 10 && step < 55) continue;
      if (r.chance(0.3)) await connection.release();
      if (r.chance(0.5)) await connection.do(() => talk.send());
      if (r.chance(0.4)) await connection.do(() => talk.receive());
      if (r.chance(0.3)) await connection.do(() => talk.sync());
      if (r.chance(0.03)) await connection.do(() => talk.alone(() => talk.load()));
      if (r.chance(0.03)) {
        const path = `talks/${talk.id}/changes?client=${toBase64Url(randomBytes(12))}&seq=1&base=${talk.version}`;
        await connection.do(() =>
          assert.rejects(
            talk.account.request('POST', path, Uint8Array.of(2, ...randomBytes(40))),
            (e) => /fetch failed/.test(e.message) || code(400, 'invalid')(e),
          ),
        );
      }
    }
    same();
  }
  await each(({ connection }) => {
    connection.faults = {};
    return connection.release();
  });
  const talks = people.map(({ talk }) => talk);
  for (let round = 0; round < ROUNDS; round++) for (const talk of talks) await talk.sync();
  same();
  const { text } = await accounts[0].open(first.id);
  assert.deepEqual(
    talks.map((talk) => [talk.unsent, talk.text === text]),
    Array(DEVICES).fill([false, true]),
    `talk ${seed}`,
  );
  assert.equal(lettersOutside(text), '', `talk ${seed}`);
  const asides = people.flatMap(({ kept }) => kept.asides.map(({ mine }) => mine));
  const typed = people.flatMap(({ words }) => words.map(({ text }) => text));
  const found = new Map();
  for (const word of wordsIn(text)) found.set(word, (found.get(word) ?? 0) + 1);
  const whole = new Set([...typed, ...wordsIn(DECK)]);
  const [inAsides, inRemoved] = [asides, removed].map((texts) => new Set(texts.flatMap(wordsIn)));
  const held = typed.filter((word) => !found.has(word) && inAsides.has(word));
  const gone = typed.filter((word) => !found.has(word) && inRemoved.has(word));
  const wrong = {
    torn: [...found.keys()].filter((word) => !whole.has(word) && ![...held, ...gone].some((one) => one.startsWith(word))),
    doubled: typed.filter((word) => found.get(word) > 1),
    lost: typed.filter((word) => !found.has(word) && !inAsides.has(word) && !inRemoved.has(word)),
    inOtherSlides: people.flatMap(({ words }) => words.filter((word) => found.has(word.text) && headingAt(text, text.indexOf(word.text)) !== word.heading)),
  };
  assert.deepEqual(wrong, { torn: [], doubled: [], lost: [], inOtherSlides: [] }, `talk ${seed}`);
  return { asides: asides.length, held: held.length, typed: typed.length };
}

for (const [what, seeds, options, isRight] of [
  ['the words are typed letter by letter', [1, 2, 3], {}, ({ asides, held }) => asides === 0 && held === 0],
  ['slides are deleted and moved', [4, 5, 6], { conflicts: 0.15 }, ({ held }) => held > 0],
  ['an older copy of the server is put back', [7, 8, 9], { conflicts: 0.05, byLetter: false, putsBack: true }, ({ asides }) => asides > 0],
  ['devices are started again', [10, 11, 12], { restarts: 0.1 }, ({ asides }) => asides === 0],
  ['devices are started again and slides are deleted and moved', [13, 14, 15], { conflicts: 0.1, restarts: 0.1 }, () => true],
  ['devices are started again and an older copy of the server is put back', [16, 17, 18], { restarts: 0.1, byLetter: false, putsBack: true }, () => true],
])
  test(
    `three people have one text with each word once and whole, or held for its author, while requests are lost and ${what}`,
    { timeout: 120_000 },
    async (t) => {
      const disk = heldFlushes(t);
      const server = await syncServer(t);
      const accounts = [];
      for (let i = 0; i < DEVICES; i++) accounts.push(await server.person(`person${i}`));
      for (const seed of seeds) {
        const found = await randomTalk(t, { server, disk, accounts }, seed, options);
        t.diagnostic(JSON.stringify(found));
        assert.ok(isRight(found), `talk ${seed}: ${JSON.stringify(found)}`);
      }
    },
  );
