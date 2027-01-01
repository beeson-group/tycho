import assert from 'node:assert/strict';
import test from 'node:test';
import { connection, count, DECK, isKilled, Kept, rows, settle, syncServer, through } from './helpers/sync.mjs';

const typeIn = (device, slide, words) => {
  const at = device.page.indexOf('.</p>', device.page.indexOf(`<h2>Slide ${slide}</h2>`));
  device.change([{ start: at, end: at, text: ` ${words}` }]);
};
const replaceSlide = (device, slide, words) => {
  const start = device.page.indexOf('<p>', device.page.indexOf(`<h2>Slide ${slide}</h2>`));
  device.change([{ start, end: device.page.indexOf('</p>', start), text: `<p>${words}` }]);
};
const unlessKilled = (e) => {
  if (!isKilled(e)) throw e;
};

async function devicesOf(t, server, link = connection()) {
  const [ann, ben] = [await server.person('ann'), await server.person('ben')];
  const talk = await ann.create(DECK);
  await talk.share(ben.id, 'editor', ben.key.publicKey);
  const account = through(ann, link);
  const [first, second] = [await Kept.open(account, talk.id), await Kept.open(ben, talk.id)];
  return { first, second, ann: account, link };
}

test('a device that is started again goes on with its saved talk, and asks the server only for what is new', async (t) => {
  const server = await syncServer(t);
  const { first, second, ann, link } = await devicesOf(t, server);
  await second.talk.write('comments', new TextEncoder().encode('a comment'));
  await settle(first.talk, second.talk);
  typeIn(first, 0, 'by Ann');
  link.lost = /POST/;
  await assert.rejects(first.talk.send(), /fetch failed/);
  link.lost = null;
  typeIn(first, 1, 'later Ann');
  typeIn(second, 2, 'by Ben');
  await second.talk.sync();

  first.restart(ann);
  link.asked.length = 0;
  for (const words of ['by Ann', 'later Ann']) assert.equal(count(first.talk.text, words), 1);
  assert.deepEqual([...first.talk.parts.keys()].sort(), ['comments', 'index.html']);
  await settle(first.talk, second.talk);
  assert.equal(first.talk.text, second.talk.text);
  for (const words of ['by Ann', 'later Ann', 'by Ben']) assert.equal(count(second.talk.text, words), 1);
  assert.ok(
    link.asked.every((one) => /^(GET|POST) changes$/.test(one)),
    link.asked.join(),
  );
  assert.equal(rows(server, 'SELECT * FROM changes').length, 3);
});

const STEPS = [
  ({ first }) => (typeIn(first, 0, 'one'), first.talk.sync()),
  ({ first, second }) => (typeIn(second, 0, 'two'), second.talk.sync().then(() => first.talk.sync())),
  ({ first, link }) => {
    typeIn(first, 1, 'three');
    link.lost = /POST/;
    return first.talk.send().then(
      () => assert.fail('the answer was lost'),
      (e) => {
        link.lost = null;
        if (!/fetch failed/.test(e.message)) throw e;
      },
    );
  },
  ({ first, second }) => {
    typeIn(second, 1, 'four');
    typeIn(first, 1, 'five');
    return second.talk.sync().then(() => first.talk.sync());
  },
  ({ first }) => (typeIn(first, 2, 'six'), first.talk.alone(() => first.talk.load())),
  ({ first, second }) => {
    replaceSlide(second, 3, 'seven');
    return second.talk.sync().then(() => {
      replaceSlide(first, 3, 'eight');
      return first.talk.sync();
    });
  },
  ({ first }) => first.talk.write('comments', new TextEncoder().encode('a comment')).then(() => first.talk.sync()),
  ({ first }) => (typeIn(first, 4, 'nine'), first.talk.sync()),
];
const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'nine'];

async function playedWith(t, kill) {
  const server = await syncServer(t);
  const played = await devicesOf(t, server);
  const { first, second, ann } = played;
  first.talk.foldAfter = 2;
  const { saves } = first;
  if (kill) first.kill = { ...kill, at: saves + kill.at };
  let kills = 0;
  for (const step of STEPS) {
    await step(played).catch((e) => {
      unlessKilled(e);
      kills++;
      first.restart(ann);
    });
    played.link.lost = null;
  }
  first.kill = null;
  const all = first.saves - saves;
  await settle(first.talk, second.talk);
  await settle(first.talk, second.talk);
  const { text } = first.talk;
  assert.deepEqual([first.page, second.page, second.talk.text], [text, text, text]);
  for (const word of WORDS) assert.equal(count(text, word), 1, word);
  assert.equal(count(text, 'seven') + count(text, 'eight'), 1);
  const aside = [...first.asides, ...second.asides].map(({ mine }) => mine).join();
  for (const word of ['seven', 'eight']) assert.ok(count(text, word) === 1 || aside.includes(word), `${word} is neither in the talk nor in an aside`);
  assert.equal(kills, kill ? 1 : 0);
  return all;
}

test('a device that is killed before or after any of its saves sends each change once and loses no word', { timeout: 300_000 }, async (t) => {
  const saves = await playedWith(t, null);
  assert.ok(saves > 10, `${saves}`);
  const kills = Array.from({ length: saves }, (_, at) => [true, false].map((isBefore) => ({ at, isBefore }))).flat();
  const each = async () => {
    for (let kill = kills.shift(); kill; kill = kills.shift())
      await playedWith(t, kill).catch((e) => {
        throw new Error(`killed ${kill.isBefore ? 'before' : 'after'} save ${kill.at}: ${e.message}`, { cause: e });
      });
  };
  await Promise.all(Array.from({ length: 4 }, each));
});

test('a device that took a new identifier and is killed before the answer to a change has the word of the change once', async (t) => {
  const server = await syncServer(t);
  const { first, second, ann } = await devicesOf(t, server);
  const other = Object.assign(new Kept(), first.copy());
  other.start(ann, first.talk.key);
  const { client } = first.talk.device;
  typeIn(other, 1, 'theirs');
  await other.talk.sync();
  await first.talk.sync();
  assert.notEqual(first.talk.device.client, client);
  typeIn(first, 0, 'once');
  assert.equal(await first.talk.send(), true);
  first.restart(ann);
  await settle(first.talk, other.talk, second.talk);
  for (const { talk } of [first, other, second]) assert.deepEqual([count(talk.text, 'theirs'), count(talk.text, 'once')], [1, 1]);
  assert.equal(rows(server, 'SELECT * FROM changes').length, 2);
});
