import assert from 'node:assert/strict';
import test from 'node:test';
import { BOX_MAX } from '../../src/sync/protocol.ts';
import { SEAL_BYTES, sumOf, TalkKey } from '../../src/sync/seal.ts';
import { SyncAccount, SyncTalk } from '../../src/sync/talk.ts';
import { random } from '../../test/helpers/devices.mjs';
import { code, connection, count, DECK, newWord, rows, settle, syncServer, writeWord } from './helpers/sync.mjs';

const PIECE = BOX_MAX - SEAL_BYTES;

function running({ url, session, key }, request) {
  const run = { on: true };
  run.account = new SyncAccount({
    url,
    session,
    key,
    fetch: async (...of) => {
      if (!run.on) throw new TypeError('fetch failed');
      return request(...of);
    },
  });
  return run;
}

async function devicesOf(people, request = fetch) {
  const talk = await people[0].create(DECK);
  for (const person of people.slice(1)) await talk.share(person.id, 'editor', person.key.publicKey);
  return Promise.all(people.map((person) => kept(person, talk.id, request)));
}

async function kept(person, id, request) {
  const device = { saved: null, lengths: [], run: running(person, fetch) };
  device.talk = await device.run.account.open(id);
  const save = () => {
    const { start, again, changes, state } = JSON.parse(JSON.stringify(device.talk.unsaved()));
    const before = again ? [] : (device.saved?.changes ?? []).filter(({ n }) => !start || n > start.n);
    device.saved = { start: start ?? device.saved.start, changes: [...before, ...changes], state };
    device.lengths.push(device.saved.changes.length);
  };
  device.restart = async (to = request) => {
    const { text, foldAfter, key } = device.talk;
    device.run.on = false;
    device.talk.onChange = null;
    device.run = running(person, to);
    const saved = JSON.parse(JSON.stringify(device.saved));
    device.talk = new SyncTalk(device.run.account, await TalkKey.from(id, key.raw), saved);
    device.talk.edit(text);
    Object.assign(device.talk, { foldAfter, onChange: save });
  };
  save();
  await device.restart();
  return device;
}

test('a device that is started again goes on with its saved talk, and asks the server only for what is new', async (t) => {
  const server = await syncServer(t);
  const link = connection();
  const [first, second] = await devicesOf([await server.person('ann'), await server.person('ben')], link.fetch);
  await second.talk.write('comments', new TextEncoder().encode('a comment'));
  await settle(first.talk, second.talk);
  first.talk.edit(first.talk.text.replace('Words of slide 0', 'Words of Ann'));
  link.lost = /./;
  await assert.rejects(first.talk.send());
  link.lost = null;
  first.talk.edit(first.talk.text.replace('Words of slide 1', 'Later words of Ann'));
  second.talk.edit(second.talk.text.replace('Words of slide 2', 'Words of Ben'));
  await second.talk.sync();

  await first.restart();
  link.asked.length = 0;
  assert.equal(first.talk.text, DECK.replace('Words of slide 0', 'Words of Ann').replace('Words of slide 1', 'Later words of Ann'));
  assert.deepEqual([...first.talk.parts.keys()].sort(), ['comments', 'index.html']);
  await settle(first.talk, second.talk);
  assert.equal(first.talk.text, second.talk.text);
  for (const words of ['Words of Ann', 'Later words of Ann', 'Words of Ben']) assert.equal(count(second.talk.text, words), 1);
  assert.ok(
    link.asked.every((one) => /^(GET|POST) changes$/.test(one)),
    link.asked.join(),
  );
  assert.equal(rows(server, 'SELECT * FROM changes').length, 3);
});

for (const seed of [1, 2, 3])
  test(`each word is in the talk once while devices are started again at any time and answers are lost (${seed})`, { timeout: 120_000 }, async (t) => {
    const server = await syncServer(t);
    const r = random(seed);
    const lossy = async (...request) => {
      if (r.chance(0.08)) throw new TypeError('fetch failed');
      const answer = await fetch(...request);
      if (r.chance(0.08)) throw new TypeError('fetch failed');
      return answer;
    };
    const devices = await devicesOf([await server.person('ann'), await server.person('ben'), await server.person('cleo')], lossy);
    for (const { talk } of devices) talk.foldAfter = 12;
    const words = [];
    for (let i = 0; i < 240; i++) {
      const device = devices[r.int(devices.length)];
      if (r.chance(0.6)) {
        words.push(newWord());
        writeWord(device.talk, r, words.at(-1));
      }
      const syncing = r.chance(0.7) ? device.talk.sync().catch((e) => assert.match(e.message, /fetch failed/)) : null;
      if (r.chance(0.15)) await device.restart();
      await syncing;
    }
    for (const device of devices) await device.restart(fetch);
    await settle(...devices.map(({ talk }) => talk));
    const { text } = devices[0].talk;
    for (const { talk } of devices) assert.equal(talk.text, text);
    for (const word of words) assert.equal(count(text, word), 1, word);
    assert.ok(Math.max(...devices.flatMap(({ lengths }) => lengths)) < 120);
  });

test('a file is read and written in pieces, and its download goes on after the last piece that arrived', { timeout: 60_000 }, async (t) => {
  const server = await syncServer(t);
  const link = connection();
  const talk = await (await server.person('ann', link)).create(DECK);
  const film = Uint8Array.from({ length: 2 * PIECE + 5 }, (_, i) => i ^ (i >> 9));
  const asked = [];
  const read = async (start, end) => {
    asked.push(end - start);
    return film.subarray(start, end);
  };
  await talk.write('files/film.mp4', { size: film.length, sum: await sumOf(film), read });
  assert.deepEqual(asked, [PIECE, PIECE, 5]);
  const pieces = [];
  const take = async (piece) => {
    if (pieces.length === 1 && !link.broke) throw (link.broke = new Error('the device was turned off'));
    pieces.push(Buffer.from(piece));
  };
  await assert.rejects(talk.readPieces('files/film.mp4', take), /turned off/);
  await talk.readPieces('files/film.mp4', take, pieces.length);
  assert.deepEqual(
    pieces.map(({ length }) => length),
    [PIECE, PIECE, 5],
  );
  assert.ok(Buffer.concat(pieces).equals(film));
  const { file } = talk.parts.get('files/film.mp4');
  await assert.rejects(talk.readPieces('files/other.mp4', take), code(404, 'not-found'));
  await talk.write('files/film.mp4', film);
  assert.equal(talk.parts.get('files/film.mp4').file, file);
});
