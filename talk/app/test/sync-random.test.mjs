import assert from 'node:assert/strict';
import test from 'node:test';
import { random } from '../../test/helpers/devices.mjs';
import { appWith, DECK, OTHER_ORDER, rows, settle, syncServer, typeWord } from './helpers/sync.mjs';

const MINUTE = 60_000;
const DEVICES = 3;
const LETTERS = 'abcdefghiklmnoprstuvwxy';
const wordOf = (i) => `${LETTERS[i % 23]}${LETTERS[Math.floor(i / 23) % 23]}${LETTERS[(i * 7) % 23]}qzj`;
const placesOf = (text, word) => [...text.matchAll(new RegExp(`(?<![a-zA-Z])${word}(?![a-zA-Z])`, 'g'))].map(({ index }) => index);
const lettersOutside = (text) =>
  text
    .replace(/<(h2|p)>[^<]*<\/\1>/g, '')
    .replace(/<[^>]*>/g, '')
    .trim();

class Typing {
  words = [];
  torn = 0;
  now = new Map();

  constructor(r, byLetter) {
    this.r = r;
    this.byLetter = byLetter;
  }

  isOpen(talk) {
    const now = this.now.get(talk);
    return now !== undefined && now.typed !== now.word;
  }

  type(talk, slide, whole = !this.byLetter) {
    const { now, r, words } = this;
    if (this.isOpen(talk)) {
      const { word, typed } = now.get(talk);
      const [at, ...more] = placesOf(talk.text, typed);
      if (at !== undefined && !more.length) {
        const next = word.slice(0, whole ? undefined : typed.length + r.int(2) + 1);
        talk.edit(talk.text.slice(0, at) + next + talk.text.slice(at + typed.length));
        now.set(talk, { word, typed: next });
        return;
      }
      this.torn++;
      words.splice(words.indexOf(word), 1);
      now.delete(talk);
    }
    if (talk.unsent && this.byLetter && !whole) return;
    const word = wordOf(words.length + this.torn);
    words.push(word);
    now.set(talk, { word, typed: word.slice(0, whole ? undefined : 3) });
    typeWord(talk, r, now.get(talk).typed, slide);
  }
}

async function randomTalk(t, seed, { order, drops = 0, byLetter = false }) {
  const r = random(seed);
  const server = await syncServer(t);
  const people = [];
  for (let i = 0; i < DEVICES; i++) people.push(await server.person(`person${i}`, order && i === DEVICES - 1 ? { app: order } : {}));
  const talks = [await people[0].create(DECK)];
  for (const person of people.slice(1)) {
    await talks[0].share(person.id, 'editor', person.key.publicKey);
    talks.push(await person.open(talks[0].id));
  }
  for (const talk of talks) talk.foldAfter = 40;
  const typing = new Typing(r, byLetter);
  for (let i = 0; i < 120; i++) {
    typing.type(talks[r.int(DEVICES)], r.chance(0.7) ? 0 : undefined);
    for (const talk of talks) {
      if (r.chance(0.5)) await talk.send();
      if (r.chance(0.5)) await talk.receive();
      if (r.chance(0.2)) await talk.sync();
    }
    if (r.chance(drops)) rows(server, 'DELETE FROM changes WHERE n = (SELECT max(n) - ? FROM changes)', r.int(3));
    t.mock.timers.tick(MINUTE / 6);
  }
  for (let i = 0; i < 6; i++) {
    if (i === 3) talks.push(await people[0].open(talks[0].id));
    for (const talk of i < 4 ? talks : [talks[i - 4]]) typing.type(talk, undefined, true);
    await settle(...talks);
    t.mock.timers.tick(MINUTE);
  }
  for (const talk of talks) while (typing.isOpen(talk)) typing.type(talk, undefined, true);
  await settle(...talks);
  const [{ text }] = talks;
  return {
    texts: new Set(talks.map((talk) => talk.text)).size,
    outside: lettersOutside(text),
    doubled: typing.words.filter((word) => placesOf(text, word).length > 1),
    lost: typing.words.filter((word) => !placesOf(text, word).length),
    glued: text.match(/[a-z]  |  [a-z]|j[a-z]/g) ?? [],
    torn: typing.torn,
  };
}

for (const [what, seeds, { other, ...options }] of [
  ['nothing is lost', [1, 2], {}],
  ['the server drops changes', [1, 2, 3, 4], { drops: 0.1 }],
  ['one device merges in another way', [1, 2, 3, 4], { other: OTHER_ORDER }],
  ['the server drops changes and one device merges in another way', [1, 2, 3, 4], { drops: 0.1, other: OTHER_ORDER }],
  ['each word is sent in parts', [1, 2], { byLetter: true }],
  ['each word is sent in parts and the server drops changes', [1, 2, 3, 4], { byLetter: true, drops: 0.1 }],
])
  test(`three people who type fast have one text with every word once and within a text element while ${what}`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const order = other && (await appWith(t, other));
    for (const seed of seeds) {
      const { glued, torn, ...found } = await randomTalk(t, seed, { ...options, order });
      assert.deepEqual(found, { texts: 1, outside: '', doubled: [], lost: [] }, `talk ${seed}`);
      if (!options.byLetter) assert.deepEqual(glued, [], `talk ${seed}`);
      if (!options.drops) assert.equal(torn, 0, `talk ${seed}`);
    }
  });
