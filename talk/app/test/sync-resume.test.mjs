import assert from 'node:assert/strict';
import test from 'node:test';
import { nearOf } from '../../src/sync/place.ts';
import { TalkKey } from '../../src/sync/seal.ts';
import { Order, SyncAccount, SyncTalk } from '../../src/sync/talk.ts';
import { random } from '../../test/helpers/devices.mjs';
import { connection, count, DECK, newWord, postChange, rows, settle, syncServer, writeWord } from './helpers/sync.mjs';

const MINUTE = 60_000;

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

const stateOf = (order) => JSON.stringify([order.n, order.text, order.applied.list(), order.waiting]);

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
    device.order = stateOf(device.talk.order);
  };
  device.restart = async (to = request) => {
    const { text, foldAfter, key } = device.talk;
    device.run.on = false;
    device.talk.onChange = null;
    device.run = running(person, to);
    const saved = JSON.parse(JSON.stringify(device.saved));
    device.talk = new SyncTalk(device.run.account, await TalkKey.from(id, key.raw), saved);
    assert.ok(stateOf(device.talk.order) === device.order, 'the order of the talk is another one after the start');
    device.talk.edit(text);
    Object.assign(device.talk, { foldAfter, onChange: save });
  };
  save();
  await device.restart();
  return device;
}

async function writeWrongly(person, talk, words) {
  const { order } = talk;
  const at = order.text.indexOf('.</p>');
  const patches = [{ start: at, end: at, text: ` ${words}` }];
  await postChange(person, talk, { sum: '3-00000000', patches, near: nearOf(order.text, patches) });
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

test('a device that was turned off while its text was in doubt loads the talk again at its next start', async (t) => {
  const server = await syncServer(t);
  const link = connection();
  const [ann, ben] = [await server.person('ann'), await server.person('ben')];
  const [first, second] = await devicesOf([ann, ben], link.fetch);
  const loads = () => link.asked.filter((path) => path.startsWith('GET parts/')).length;
  for (const words of ['Words by nobody', 'More by nobody']) {
    await settle(second.talk);
    await writeWrongly(ben, second.talk, words);
    await first.talk.receive();
  }
  assert.equal(first.saved.state.doubted, true);
  await first.restart();
  link.asked.length = 0;
  await first.talk.receive();
  assert.equal(loads(), 1);
  assert.equal(first.saved.state.doubted, false);
  await settle(first.talk, second.talk);
  assert.equal(first.talk.text, second.talk.text);
  for (const words of ['Words by nobody', 'More by nobody']) assert.equal(count(first.talk.text, words), 1);
});

test('the start of a saved talk goes on to the rewritten deck with the changes that have no place and those that were refused', () => {
  const order = new Order(DECK, 0, []);
  const change = (n, client, seq, words, { sum = order.sumAt(n - 1), ...content } = {}) => {
    const at = DECK.indexOf('.</p>');
    return { n, base: n - 1, client, seq, account: 1, time: n, size: 1, content: { sum, patches: [{ start: at, end: at, text: words }], ...content } };
  };
  const saved = { start: null, changes: [] };
  const save = (upto) => {
    const { start, changes } = JSON.parse(JSON.stringify(order.unsaved(upto)));
    saved.start = start ?? saved.start;
    saved.changes = [...saved.changes, ...changes].filter(({ n }) => n > saved.start.n);
    const again = new Order(saved.start.text, saved.start.n, saved.start.applied, saved.start.waiting);
    again.follow(saved.changes, order.n, () => {});
    assert.equal(stateOf(again), stateOf(order));
  };
  save(0);
  for (const next of [
    () => change(1, 'one', 2, ' after a refused change', { after: 0 }),
    () => change(2, 'two', 1, ' without a place', { sum: 'unknown', near: ['words that are not there'] }),
    () => change(3, 'three', 1, ' last'),
  ])
    order.follow([next()], order.n + 1, () => {});
  assert.deepEqual(
    [order.applied.list(), order.waiting.map(({ n }) => n)],
    [
      [
        ['one', 2],
        ['three', 1],
      ],
      [2],
    ],
  );
  save(0);
  save(2);
  assert.deepEqual([saved.start.n, saved.start.waiting.length, saved.changes.length], [2, 1, 1]);
  order.follow([change(4, 'four', 1, ' more')], 4, () => {});
  save(4);
  assert.deepEqual([saved.start.n, saved.start.waiting.length, saved.changes.length], [4, 1, 0]);
});

for (const seed of [1, 2, 3, 4, 5, 6])
  test(
    `each word is in the talk once while devices are started again at any time and answers are lost${seed > 3 ? ', also with changes that fit no text' : ''} (${seed})`,
    { timeout: 120_000 },
    async (t) => {
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      const server = await syncServer(t);
      const r = random(seed);
      const lossy = async (...request) => {
        if (r.chance(0.08)) throw new TypeError('fetch failed');
        const answer = await fetch(...request);
        if (r.chance(0.08)) throw new TypeError('fetch failed');
        return answer;
      };
      const people = [await server.person('ann'), await server.person('ben'), await server.person('cleo')];
      const devices = await devicesOf(people, lossy);
      for (const { talk } of devices) talk.foldAfter = 12;
      const words = [];
      for (let i = 0; i < 240; i++) {
        const device = devices[r.int(devices.length)];
        if (r.chance(0.6)) {
          words.push(newWord());
          writeWord(device.talk, r, words.at(-1));
        }
        if (seed > 3 && r.chance(0.08)) {
          const word = newWord();
          await writeWrongly(people[r.int(people.length)], device.talk, word).then(
            () => words.push(word),
            ({ status }) => assert.equal(status, 409),
          );
        }
        const syncing = r.chance(0.7) ? device.talk.sync().catch((e) => assert.match(e.message, /fetch failed/)) : null;
        if (r.chance(0.15)) await device.restart();
        await syncing;
        t.mock.timers.tick(MINUTE / 6);
      }
      for (let i = 0; i < 4; i++) {
        for (const device of devices) await device.restart(fetch);
        await settle(...devices.map(({ talk }) => talk));
        t.mock.timers.tick(MINUTE);
      }
      const { text } = devices[0].talk;
      for (const { talk } of devices) assert.equal(talk.text, text);
      for (const word of words) assert.equal(count(text, word), 1, word);
      assert.ok(Math.max(...devices.flatMap(({ lengths }) => lengths)) < 120);
    },
  );
