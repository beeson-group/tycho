import assert from 'node:assert/strict';
import test from 'node:test';
import { shiftOffset } from '../../src/session/patch.ts';
import { randomBytes, toBase64Url } from '../../src/sync/seal.ts';
import { random } from '../../test/helpers/devices.mjs';
import { code, count, heldFlushes, Kept, syncServer, through, until } from './helpers/sync.mjs';

const DEVICES = 3;
const ROUNDS = 6;
const TOO_LARGE = 'this change is too large';
const FAILED = new RegExp(`fetch failed|${TOO_LARGE}`);
const ONLY = process.env.TALK_SEEDS?.split('-').map(Number);
const SLIDES = [
  '<p>The orbit of a halo family is stable near this point.</p>',
  '<ul>\n    <li>Fuel was used by both probes during their first days.</li>\n    <li>Each burn changes speed and heading at once.</li>\n  </ul>',
  '<div class="columns">\n    <div>\n      <p>Stations on Earth measure range every hour.</p>\n    </div>\n    <div>\n      <p>A lunar flyby bends any path toward home.</p>\n      <p>Small errors grow with time unless corrected.</p>\n    </div>\n  </div>',
  '<figure>\n    <img src="figures/halo.svg" alt="">\n    <figcaption>Every member has its own period.</figcaption>\n  </figure>\n  <p>Gravity of two bodies shapes this family.</p>',
  `<table>\n${['Mass ratio of a system', 'Period in days', 'Jacobi constant'].map((name, i) => `    <tr>\n      <td>${name}</td>\n      <td>${i}.5000</td>\n    </tr>\n`).join('')}  </table>\n  <p>All numbers are rounded here.</p>`,
  Array.from({ length: 12 }, (_, i) => `<p class="note">Line ${i} about transfers between distant places.</p>`).join('\n  '),
];
const DECK = `<!doctype html>\n<html>\n<head>\n  <title>Halo orbits</title>\n</head>\n<body>\n${SLIDES.map((lines, i) => `<section${i % 2 ? ' class="wide"' : ''}>\n  <h2>Slide ${i}</h2>\n  ${lines}\n</section>\n`).join('')}</body>\n</html>\n`;
const TEXTS = /(<(h2|p|li|td|title|figcaption)\b[^>]*>)([^<]*)<\/\2>/g;
const LETTERS = 'abcdefghiklmnoprstuvwxy';
const wordOf = (i) => `${LETTERS[i % 23]}${LETTERS[Math.floor(i / 23) % 23]}${LETTERS[(i * 7) % 23]}qzj`;
const pasteOf = (i) => `<pre>${`paste ${i} `.repeat(70_000)}</pre>\n`;
const wordsIn = (text) => [...text.matchAll(TEXTS)].flatMap(([, , , words]) => words.split(/[\s.]+/)).filter(Boolean);
const lettersOutside = (text) =>
  text
    .replace(/<pre>[^<]*<\/pre>/g, '')
    .replace(TEXTS, '')
    .replace(/<[^>]*>/g, '')
    .trim();
const headingAt = (text, at) => text.slice(text.lastIndexOf('<section', at), at).match(/<h2>Slide \d<\/h2>/)?.[0];

function slidesOf(text) {
  const open = [];
  const slides = [];
  for (const { index, 0: tag, 1: isEnd, 2: name } of text.matchAll(/<(\/?)([a-z][a-z0-9]*)\b[^>]*>/g)) {
    if (name === 'img') continue;
    if (!isEnd) open.push({ name, start: index });
    else {
      const { name: last, start } = open.pop() ?? {};
      assert.equal(last, name, `a tag is not closed before letter ${index}`);
      if (name === 'section') slides.push({ start, end: index + tag.length + 1, title: text.slice(start, index).match(/<h2>(.*?)<\/h2>/)?.[1] });
    }
  }
  assert.deepEqual(open, []);
  return slides;
}

class Connection {
  isCut = false;
  isReleased = false;
  left = Infinity;
  held = null;
  faults = {};
  refused = new Map();

  constructor(r) {
    this.r = r;
    this.fetch = async (url, init) => {
      const isLate = url.includes('&wait=') && r.chance(this.faults.late ?? 0);
      if (this.isLost()) throw new TypeError('fetch failed');
      if (this.isRefused(url, init)) return Response.json({ error: TOO_LARGE }, { status: 413 });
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
    return this.isCut || this.left-- <= 0 || this.r.chance(this.faults.lost ?? 0);
  }

  isRefused(url, { method }) {
    const { refused = 0 } = this.faults;
    const change = method === 'POST' && url.match(/client=[^&]+&seq=\d{2,}/)?.[0];
    if (!change || (!refused && !this.refused.has(change))) return false;
    if (!this.refused.has(change)) this.refused.set(change, this.r.chance(refused));
    return this.refused.get(change);
  }

  async do(work) {
    this.holding = Promise.withResolvers();
    const done = work().catch((e) => assert.match(e.message, FAILED));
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
  pastes = [];
  now = null;

  constructor(kept, account, connection, r) {
    Object.assign(this, { kept, account, connection, r });
    kept.talk.foldAfter = 10;
    kept.onPatches = (patches) => {
      if (this.now) this.now.caret = shiftOffset(this.now.caret, patches, false);
    };
  }

  get talk() {
    return this.kept.talk;
  }

  async restart(requests) {
    const { account, connection, kept, r, talk } = this;
    connection.left = 2 * requests + r.int(2);
    await connection.do(() => (r.chance(0.5) ? talk.sync() : talk.receive()));
    connection.isCut = true;
    this.connection = Object.assign(new Connection(r), { refused: connection.refused });
    kept.restart(through(account, this.connection));
    await connection.release();
  }

  async putBack(copy) {
    await this.restart(0);
    Object.assign(this.kept, copy);
    this.kept.restart(through(this.account, this.connection));
    this.now = null;
  }

  change(patches) {
    this.kept.change(patches);
  }

  insert(start, text) {
    this.change([{ start, end: start, text }]);
  }

  linesIn({ start, end }) {
    return [...this.talk.text.slice(start, end).matchAll(TEXTS)]
      .filter(([, , name]) => name === 'p' || name === 'li')
      .map(({ index, 1: tag, 3: words }) => ({ from: start + index + tag.length, words }));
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
    const lines = this.linesIn(slides[r.chance(0.7) ? 0 : r.int(slides.length)]);
    const { from, words } = lines[r.chance(0.7) ? 0 : r.int(lines.length)];
    const spaces = [...words.matchAll(/ /g)].map(({ index }) => from + index);
    const place = r.chance(0.6) ? from + words.length - 1 : spaces[r.int(spaces.length)];
    const typed = { text: word.slice(0, Math.max(3, letters)), heading: headingAt(talk.text, place) };
    this.words.push(typed);
    this.insert(place, ` ${typed.text}`);
    this.now = typed.text === word ? null : { word, typed, caret: place + 1 + typed.text.length };
    return true;
  }

  removeSlide() {
    const slides = slidesOf(this.talk.text).filter(({ title }) => title !== 'Slide 0');
    if (!slides.length) return null;
    const { start, end, title } = slides[this.r.int(slides.length)];
    const text = this.talk.text.slice(start, end);
    this.change([{ start, end, text: '' }]);
    return { title, text };
  }

  replaceWord(word) {
    const words = slidesOf(this.talk.text)
      .flatMap((slide) => this.linesIn(slide))
      .flatMap(({ from, words }) => [...words.matchAll(/\b\w*[a-z]{2,}(?=[ .])/g)].map((found) => ({ start: from + found.index, text: found[0] })));
    if (!words.length) return null;
    const { start, text } = words[this.r.int(words.length)];
    this.words.push({ text: word, heading: headingAt(this.talk.text, start) });
    this.change([{ start, end: start + text.length, text: word }]);
    return { text: `<p>${text}</p>` };
  }

  moveSlide() {
    const { r, talk } = this;
    const { text } = talk;
    const slides = slidesOf(text);
    if (slides.length < 2) return;
    const i = r.int(slides.length);
    const k = (i + 1 + r.int(slides.length - 1)) % slides.length;
    const { start, end } = slides[i];
    const at = k < i ? slides[k].start : slides[k].end;
    const moved = [
      { start, end, text: '' },
      { start: at, end: at, text: text.slice(start, end) },
    ];
    this.change(at < start ? moved.reverse() : moved);
  }

  paste(text) {
    const slides = slidesOf(this.talk.text);
    this.pastes.push(text);
    this.insert(slides[this.r.int(slides.length)].end - '</section>\n'.length, text);
  }
}

async function randomTalk(
  { server, disk, accounts },
  seed,
  { conflicts = 0, putsBack, byLetter = true, pastes = 0, restarts = 0, refused = 0, isCopied = false },
) {
  const r = random(seed);
  const first = await accounts[0].create(DECK);
  for (const account of accounts.slice(1)) await first.share(account.id, 'editor', account.key.publicKey);
  const people = [];
  for (const [i, account] of accounts.entries()) {
    const connection = new Connection(random(100 * seed + i));
    people.push(new Person(await Kept.open(through(account, connection), first.id), account, connection, r));
  }
  const removed = [];
  let words = 0;
  let pasted = 0;
  const same = () => people.forEach(({ kept, talk }, i) => assert.ok(kept.page === talk.text, `the page of person ${i} has another text`));
  const write = () => {
    const person = people[r.int(people.length)];
    if (pasted < 2 && r.chance(pastes)) person.paste(pasteOf(pasted++));
    else if (!r.chance(conflicts)) words += person.type(wordOf(words), byLetter ? 1 + r.int(3) : Infinity);
    else if (r.chance(0.2)) removed.push(person.removeSlide());
    else if (r.chance(0.3)) removed.push(person.replaceWord(wordOf(words++)));
    else for (let n = 1 + r.int(2); n > 0; n--) person.moveSlide();
  };
  const endsBeforeTheFlush = async () => {
    for (const { connection } of people) await connection.release();
    const copy = await server.copy();
    disk.hold();
    for (const { connection } of people) connection.faults = {};
    const running = people.flatMap(({ talk }) => [talk.send(), talk.receive(200)]).map((work) => work.catch((e) => assert.match(e.message, FAILED)));
    if (people.some(({ talk }) => talk.unsent)) await until(() => disk.waiting.length);
    await new Promise((next) => setTimeout(next, 20));
    for (const { connection } of people) connection.isCut = true;
    disk.release();
    await Promise.all(running);
    await server.putBack(copy);
    for (const { connection } of people) connection.isCut = false;
  };
  const far = r.int(DEVICES);
  const restored = people[(far + 1) % DEVICES];
  let older = null;
  const startsACopy = () => {
    const connection = new Connection(random(100 * seed + DEVICES));
    const kept = Object.assign(new Kept(), restored.kept.copy());
    kept.start(through(restored.account, connection), restored.talk.key);
    people.push(new Person(kept, restored.account, connection, r));
  };
  for (let step = 0; step < 90; step++) {
    write();
    if (putsBack === 'server' && step === 30) older = await server.copy();
    if (putsBack === 'server' && step === 60) await server.putBack(older);
    if (isCopied && step === 30) startsACopy();
    if (putsBack === 'device' && step === 20)
      older = { copy: restored.kept.copy(), words: restored.words.map(({ text }) => text), pastes: restored.pastes.length };
    if (putsBack === 'device' && step === 60) {
      await restored.putBack(older.copy);
      for (const [i, word] of restored.words.entries()) word.least = older.words[i] ?? '';
    }
    if (putsBack !== 'server' && step % 40 === 25) await endsBeforeTheFlush();
    for (const [i, person] of people.entries()) {
      const isAway = i === far && step > 10 && step < 55;
      if (r.chance(restarts)) await person.restart(isAway ? 0 : r.int(4));
      const { connection, talk } = person;
      connection.faults = { lost: 0.08, late: 0.15, refused };
      if (isAway) continue;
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
  for (const { connection } of people) {
    connection.faults = {};
    await connection.release();
  }
  for (let round = 0; round < ROUNDS; round++) for (const { talk } of people) await talk.sync().catch((e) => assert.equal(e.message, TOO_LARGE));
  same();
  const { text } = await accounts[0].open(first.id);
  assert.deepEqual(
    people.map(({ talk }) => [talk.unsent, talk.text === text]),
    people.map(() => [false, true]),
  );
  assert.equal(lettersOutside(text), '');
  const gone = removed.filter(Boolean);
  const titles = slidesOf(text).map(({ title }) => title);
  const wordsOf = (texts) => new Set(texts.flatMap(({ mine, text }) => wordsIn(mine ?? text)));
  const inRemoved = wordsOf(gone);
  const found = new Map();
  for (const word of wordsIn(text)) found.set(word, (found.get(word) ?? 0) + 1);
  const typed = people.flatMap(({ words, kept }) => {
    const inAsides = wordsOf(kept.asides);
    return words.map(({ least, ...word }) => {
      const isIn = (words) => words.some((one) => one.startsWith(least ?? word.text));
      return { ...word, times: found.get(word.text) ?? 0, isHeld: isIn([...inAsides, ...found.keys()]), isGone: isIn([...inRemoved]) };
    });
  });
  const whole = new Set([...typed.map(({ text }) => text), ...wordsIn(DECK)]);
  const missing = typed.filter(({ times }) => !times);
  const textsOf = (words) => words.map(({ text }) => text);
  const wrong = {
    torn: [...found.keys()].filter((word) => !whole.has(word) && !missing.some(({ text }) => text.startsWith(word))),
    doubled: textsOf(typed.filter(({ times }) => times > 1)),
    lost: textsOf(missing.filter(({ isHeld, isGone }) => !isHeld && !isGone)),
    inOtherSlides: textsOf(typed.filter(({ times, text: word, heading }) => times && headingAt(text, text.search(new RegExp(`\\b${word}\\b`))) !== heading)),
    slides: SLIDES.map((_, i) => `Slide ${i}`).filter((title) => {
      const times = titles.filter((one) => one === title).length;
      return times > 1 || (!times && !gone.some((one) => one.title === title));
    }),
    pastes: people.flatMap(({ pastes, kept }, i) =>
      pastes
        .filter((paste, k) => {
          const isOld = putsBack === 'device' && people[i] === restored && k >= older.pastes;
          const times = count(text, paste);
          return times > 1 || (!times && !isOld && ![...kept.asides.map(({ mine }) => mine), ...textsOf(gone)].some((one) => one.includes(paste)));
        })
        .map((paste) => paste.slice(5, 13)),
    ),
  };
  assert.deepEqual(wrong, { torn: [], doubled: [], lost: [], inOtherSlides: [], slides: [], pastes: [] });
  return { asides: people.flatMap(({ kept }) => kept.asides).length, held: missing.filter(({ isHeld }) => isHeld).length, typed: typed.length, pasted };
}

for (const [what, seeds, options, isRight] of [
  ['the words are typed letter by letter', [1, 2], {}, ({ asides, held }) => asides === 0 && held === 0],
  ['slides are deleted and moved, and devices are started again', [12, 14, 34], { conflicts: 0.2, restarts: 0.05 }, ({ held }) => held > 0],
  ['slides with large texts are moved', [6, 7], { conflicts: 0.2, byLetter: false, pastes: 0.1 }, ({ pasted }) => pasted === 2],
  ['an older copy of the server is put back', [7, 25], { conflicts: 0.1, byLetter: false, putsBack: 'server' }, ({ asides }) => asides > 0],
  ['an older state of a device is put back', [4, 12, 105, 203], { conflicts: 0.1, putsBack: 'device' }, () => true],
  ['two devices are started from one state', [101, 104], { conflicts: 0.1, isCopied: true }, ({ asides }) => asides > 0],
  ['devices are started again', [10, 11], { restarts: 0.1 }, ({ asides, held }) => asides === 0 && held === 0],
  ['devices are started again and an older copy of the server is put back', [16, 17], { restarts: 0.1, byLetter: false, putsBack: 'server' }, () => true],
  ['the server refuses some changes and devices are started again', [20, 21], { restarts: 0.05, refused: 0.1 }, ({ held }) => held > 0],
])
  test(
    `three people have one text with each slide and each word once and whole, or held for its author, while requests are lost and ${what}`,
    { timeout: ONLY ? 1_200_000 : 120_000 },
    async (t) => {
      const disk = heldFlushes(t);
      const server = await syncServer(t);
      const accounts = [];
      for (let i = 0; i < DEVICES; i++) accounts.push(await server.person(`person${i}`));
      const failed = [];
      for (const seed of ONLY ? Array.from({ length: ONLY[1] - ONLY[0] + 1 }, (_, i) => ONLY[0] + i) : seeds) {
        const found = await randomTalk({ server, disk, accounts }, seed, options).catch((e) => {
          t.diagnostic(`talk ${seed} failed: ${e.message}`);
          failed.push(seed);
          return null;
        });
        t.diagnostic(`talk ${seed}: ${JSON.stringify(found)}`);
        if (!ONLY && found) assert.ok(isRight(found), `talk ${seed}: ${JSON.stringify(found)}`);
      }
      assert.deepEqual(failed, [], 'these talks failed');
    },
  );
