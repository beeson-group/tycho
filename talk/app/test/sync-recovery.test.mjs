import assert from 'node:assert/strict';
import test from 'node:test';
import { NewerFormat, randomBytes, toBase64Url } from '../../src/sync/seal.ts';
import {
  appWith,
  bytes,
  code,
  connection,
  count,
  DECK,
  edit,
  postChange,
  replaceWords,
  rows,
  settle,
  shared,
  startedFrom,
  stateOf,
  syncServer,
  textOf,
} from './helpers/sync.mjs';

const MINUTE = 60_000;
const loadsOf = ({ asked }) => asked.filter((path) => path.startsWith('GET parts/')).length;

const same = (words, ...talks) => {
  for (const talk of talks) {
    assert.equal(talk.text, talks[0].text);
    for (const word of words) assert.equal(count(talk.text, word), 1, word);
  }
};

const addAt = (text, words) => [{ start: text.indexOf('.</p>'), end: text.indexOf('.</p>'), text: words }];

test('a device goes on after its change was refused as too old and is in a conflict with a stored one', async (t) => {
  const { ann, first, second } = await shared(t);
  replaceWords(first, 0, 'Mine');
  replaceWords(second, 0, 'Theirs');
  second.foldAfter = 1;
  await second.sync();
  await second.sync();
  assert.equal(await first.send(), false);
  replaceWords(first, 1, 'Typed after it');
  for (let i = 2; i < 5; i++) {
    await first.sync();
    replaceWords(first, i, `Edit ${i}`);
  }
  await settle(first, second);
  const words = ['Theirs', 'Typed after it', 'Edit 2', 'Edit 3', 'Edit 4'];
  same(words, first, second, await ann.open(first.id));
  assert.equal(
    first.text,
    words.reduce((text, by, i) => text.replace(`Words of slide ${i}`, by), DECK),
  );
  assert.deepEqual(first.asides, [{ base: DECK, mine: DECK.replace('Words of slide 0', 'Mine').replace('Words of slide 1', 'Typed after it') }]);
  assert.deepEqual(second.asides, []);
});

test('a change with another checksum is void on every device and for a viewer, and the edits after it are kept', async (t) => {
  const { server, ann, ben, first, second } = await shared(t);
  await postChange(ann, first, { sum: '3-00000000', patches: addAt(DECK, ' by nobody') });
  replaceWords(first, 1, 'Words of Ann');
  replaceWords(second, 2, 'Words of Ben');
  await settle(first, second);
  const text = DECK.replace('Words of slide 1', 'Words of Ann').replace('Words of slide 2', 'Words of Ben');
  for (const talk of [first, second, await ben.open(first.id)]) assert.equal(talk.text, text);
  for (const { asides } of [first, second]) assert.deepEqual(asides, []);
  replaceWords(first, 3, 'Words after them');
  first.foldAfter = 1;
  await first.sync();
  assert.equal(rows(server, 'SELECT upto FROM talks')[0].upto, first.device.order.n);
});

test('a talk that is loaded while changes are received does not go back to an older text', async (t) => {
  const { ann, first, second } = await shared(t);
  const { fetch } = ann;
  const [held, released] = [Promise.withResolvers(), Promise.withResolvers()];
  ann.fetch = async (url, init) => {
    const answer = await fetch(url, init);
    if (!url.includes('whole=0')) return answer;
    held.resolve();
    await released.promise;
    return answer;
  };
  const loaded = first.alone(() => first.load());
  await held.promise;
  replaceWords(second, 0, 'Words of Ben');
  await second.sync();
  await first.receive();
  released.resolve();
  await loaded;
  assert.equal(first.text, DECK.replace('Words of slide 0', 'Words of Ben'));
  assert.deepEqual(first.asides, []);
});

test('a talk is loaded at most once a minute by each device while changes with another checksum keep coming', async (t) => {
  const [a, b] = [connection(), connection()];
  const { ann, first, second } = await shared(t, { ann: a, ben: b });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const minutes = 5;
  const before = [a, b].map(loadsOf);
  for (let i = 0; i < 30; i++) {
    await postChange(ann, first, { sum: '3-00000000', patches: addAt(DECK, ` w${i}`) });
    await Promise.all([first.sync(), second.sync()]);
    t.mock.timers.tick((minutes * MINUTE) / 30);
  }
  for (const [i, link] of [a, b].entries()) assert.ok(loadsOf(link) - before[i] <= minutes + 1, `${loadsOf(link) - before[i]} loads`);
  replaceWords(first, 1, 'Words of Ann');
  await settle(first, second);
  for (const talk of [first, second]) assert.equal(talk.text, DECK.replace('Words of slide 1', 'Words of Ann'));
});

const losesAChange = (account) => {
  const { fetch } = account;
  const link = { isLost: false };
  account.fetch = async (url, init) => {
    const answer = await fetch(url, init);
    if (link.isLost || !/\/changes\?past=.*&wait=/.test(url)) return answer;
    const feed = await answer.json();
    link.isLost = feed.changes.length > 0;
    return new Response(JSON.stringify({ ...feed, changes: feed.changes.slice(1) }));
  };
  return link;
};

test('a device that missed a change finds out at the next rewritten text, takes the text of the server, and keeps its own beside it', async (t) => {
  const { ann, ben, first, second } = await shared(t);
  const link = losesAChange(ben);
  replaceWords(first, 5, 'Missed words');
  await first.sync();
  await second.receive();
  assert.equal(link.isLost, true);
  replaceWords(first, 1, 'Later words');
  first.foldAfter = 1;
  await first.sync();
  replaceWords(second, 2, 'Words not yet sent');
  const { text } = second;
  await second.receive();
  const before = DECK.replace('Words of slide 1', 'Later words');
  assert.deepEqual(second.asides, [{ base: before, mine: text.replace('Words of slide 1', 'Later words') }]);
  await settle(first, second);
  same(['Missed words', 'Later words', 'Words not yet sent'], first, second, await ann.open(first.id));
});

const losesRequests = (account, isStored) => {
  const { fetch } = account;
  account.fetch = async (url, init) => {
    const answer = isStored || init?.method !== 'POST' ? await fetch(url, init) : null;
    if (init?.method === 'POST') throw new TypeError('fetch failed');
    return answer;
  };
  return () => (account.fetch = fetch);
};

test('an edit of a device that missed a change is at its place when its request was lost before the talk was loaded again', async (t) => {
  const { ann, ben, first, second } = await shared(t);
  losesAChange(ben);
  replaceWords(first, 1, 'Missed');
  await first.sync();
  await second.receive();
  replaceWords(first, 2, 'Later words');
  await first.sync();
  await second.receive();
  replaceWords(second, 4, 'Words of Ben');
  const again = losesRequests(ben);
  await assert.rejects(second.send());
  again();
  first.foldAfter = 1;
  await first.sync();
  await second.receive();
  await settle(first, second);
  const text = DECK.replace('Words of slide 1', 'Missed').replace('Words of slide 2', 'Later words').replace('Words of slide 4', 'Words of Ben');
  for (const talk of [first, second, await ann.open(first.id)]) assert.equal(talk.text, text);
});

test('an edit is in the talk once when the answer to it was lost before the talk was loaded again', async (t) => {
  const { ann, ben, first, second } = await shared(t);
  edit(second, second.text.replace('slide 4.', 'slide 4 by Ben.'));
  const again = losesRequests(ben, true);
  await assert.rejects(second.send());
  again();
  replaceWords(first, 1, 'Later words');
  await first.sync();
  await second.alone(() => second.load());
  assert.equal(second.unsent, false);
  await settle(first, second);
  const text = DECK.replace('Words of slide 1', 'Later words').replace('slide 4.', 'slide 4 by Ben.');
  for (const talk of [first, second, await ann.open(first.id)]) assert.equal(talk.text, text);
  assert.deepEqual(second.asides, []);
});

test('an edit is in the talk once when an older copy of the server was put back and the answer to it was lost', async (t) => {
  const { server, ann, ben, first, second } = await shared(t);
  const copy = await server.copy();
  edit(second, second.text.replace('slide 4.', 'slide 4 by Ben.'));
  const again = losesRequests(ben);
  await assert.rejects(second.send());
  again();
  for (const i of [0, 1]) {
    replaceWords(first, i, `Lost words ${i}`);
    await first.sync();
  }
  await second.receive();
  await server.putBack(copy);
  await first.receive();
  for (const i of [0, 1, 2]) {
    replaceWords(first, i, `Later words ${i}`);
    await first.sync();
  }
  const last = losesRequests(ben, true);
  await assert.rejects(second.send());
  last();
  await settle(first, second);
  const text = [0, 1, 2].reduce((text, i) => text.replace(`Words of slide ${i}`, `Later words ${i}`), DECK).replace('slide 4.', 'slide 4 by Ben.');
  for (const talk of [first, second, await ann.open(first.id)]) assert.equal(talk.text, text);
});

test('a device that missed a change finds out at the 64th change, and its words until then are in the talk', async (t) => {
  const { ann, ben, first, second } = await shared(t);
  losesAChange(ben);
  replaceWords(first, 5, 'Missed words');
  await first.sync();
  await second.receive();
  const type = async (from, to) => {
    for (let i = from; i < to; i++) {
      edit(first, first.text.replace('slide 1', `slide 1 w${i}`));
      await first.sync();
    }
  };
  await type(0, 50);
  await second.receive();
  assert.equal(count(second.text, 'Missed words'), 0);
  replaceWords(second, 2, 'Words of Ben');
  await second.sync();
  await type(50, 70);
  await settle(first, second);
  same(['Missed words', 'w1 ', 'w69 ', 'Words of Ben'], first, second, await ann.open(first.id));
  assert.deepEqual([first.asides.length, second.asides.length], [0, 1]);
});

test('a talk with a change that the store lost has one text on every device after the next rewritten text, and the words are kept beside it', async (t) => {
  const { server, ben, first, second } = await shared(t);
  replaceWords(first, 5, 'Dropped words');
  await settle(first, second);
  const { text } = first;
  rows(server, 'DELETE FROM changes');
  const opened = await ben.open(first.id);
  assert.equal(opened.text, DECK);
  opened.foldAfter = 1;
  replaceWords(opened, 1, 'Later words');
  await settle(first, second, opened);
  for (const talk of [first, second, opened, await ben.open(first.id)]) assert.equal(talk.text, DECK.replace('Words of slide 1', 'Later words'));
  for (const { asides } of [first, second])
    assert.deepEqual(asides, [{ base: text.replace('Words of slide 1', 'Later words'), mine: text.replace('Words of slide 1', 'Later words') }]);
});

test('a talk is not rewritten over a change with an older base', async (t) => {
  const { server, first, second } = await shared(t);
  replaceWords(first, 1, 'Words of Ann');
  await first.send();
  await first.receive();
  replaceWords(second, 0, 'Words typed meanwhile');
  await second.send();
  const { version } = first.parts.get('index.html');
  first.foldAfter = 1;
  await first.fold();
  assert.equal(rows(server, 'SELECT upto FROM talks')[0].upto, 0);
  assert.equal(first.parts.get('index.html').version, version);
});

test('a change whose base is more than 1000 changes old is refused, and the others are in the text of every device', async (t) => {
  const { ann, ben, first, second } = await shared(t);
  const post = () => postChange(ann, first, { patches: addAt(DECK, '+') });
  for (let i = 0; i < 1001; i += 77) await Promise.all(Array.from({ length: 77 }, post));
  await assert.rejects(post(), code(409, 'stale'));
  await settle(first, second);
  for (const talk of [first, second, await ben.open(first.id)]) assert.equal(talk.text, DECK.replace('.</p>', `${'+'.repeat(1001)}.</p>`));
});

test('a device that doubts its text does not rewrite the talk before it has loaded it again', async (t) => {
  const { server, ann, first, second } = await shared(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  second.foldAfter = 1;
  for (let i = 0; i < 2; i++) {
    await postChange(ann, first, { sum: '3-00000000', patches: addAt(DECK, ` w${i}`) });
    await second.receive();
  }
  const rewritten = async (words) => {
    replaceWords(second, 1, words);
    await settle(second, first);
    return rows(server, 'SELECT upto FROM talks')[0].upto > 0;
  };
  assert.equal(await rewritten('Words in the same minute'), false);
  t.mock.timers.tick(MINUTE);
  await settle(second, first);
  edit(second, second.text.replace('in the same minute', 'of slide 1'));
  assert.equal(await rewritten('Words of the next minute'), true);
  same(['Words of the next minute'], first, second);
});

test('a talk is rewritten by the device that made the last change, and not by one that only receives', async (t) => {
  const [a, b] = [connection(), connection()];
  const { first, second } = await shared(t, { ann: a, ben: b });
  for (const talk of [first, second]) talk.foldAfter = 1;
  const written = ({ asked }) => asked.filter((path) => path.startsWith('PUT pieces/')).length;
  const before = [a, b].map(written);
  for (let i = 0; i < 4; i++) {
    replaceWords(first, i, `Words of Ann ${i}`);
    await first.send();
    await second.sync();
    await first.sync();
  }
  assert.deepEqual([written(a) - before[0], written(b) - before[1]], [4, 0]);
});

test('a change is posted once while the changes of others are received', async (t) => {
  const a = connection();
  const { ann, first, second } = await shared(t, { ann: a });
  const { fetch } = ann;
  const [held, released] = [Promise.withResolvers(), Promise.withResolvers()];
  ann.fetch = async (url, init) => {
    const answer = await fetch(url, init);
    if (!url.includes('&wait=')) return answer;
    held.resolve();
    await released.promise;
    return answer;
  };
  replaceWords(second, 0, 'Words of Ben');
  await second.sync();
  const received = first.receive();
  await held.promise;
  replaceWords(first, 1, 'Words of Ann');
  await first.send();
  released.resolve();
  await received;
  await settle(first, second);
  same(['Words of Ann', 'Words of Ben'], first, second);
  assert.equal(a.asked.filter((path) => path.startsWith('POST changes')).length, 1);
});

test('a change that did not reach the server is sent as it was, after the changes of others were received', async (t) => {
  const { server, ann, first, second } = await shared(t);
  const { fetch } = ann;
  ann.fetch = (url, init) => (init.method === 'POST' ? Promise.reject(new TypeError('fetch failed')) : fetch(url, init));
  replaceWords(first, 0, 'Words of Ann');
  await assert.rejects(first.send(), /fetch failed/);
  ann.fetch = fetch;
  replaceWords(second, 1, 'Words of Ben');
  await second.sync();
  await first.receive();
  await settle(first, second);
  same(['Words of Ann', 'Words of Ben'], first, second);
  const [ben, mine, ...others] = rows(server, 'SELECT base FROM changes ORDER BY n');
  assert.deepEqual([mine.base, others], [ben.base, []]);
});

test('a server that names another part as the deck does not change the text of a device', async (t) => {
  const { server, ann, first } = await shared(t);
  await first.write('comments', bytes(`[]\n${DECK.replace('Words of slide 0', 'Words of another part')}`));
  rows(server, 'UPDATE talks SET deck = ?', await first.key.partId('comments'));
  await assert.rejects(ann.open(first.id), code(0, 'differs'));
  first.past = [];
  await assert.rejects(first.receive(), code(0, 'differs'));
  assert.equal(first.text, DECK);
});

test('a change that was not stored is sent again by a device that kept receiving while the talk was rewritten twice', async (t) => {
  const { server, ann, first, second } = await shared(t);
  const { fetch } = ann;
  ann.fetch = (url, init) => (init.method === 'POST' ? Promise.reject(new TypeError('fetch failed')) : fetch(url, init));
  replaceWords(first, 0, 'Words not yet sent');
  await assert.rejects(first.send(), /fetch failed/);
  second.foldAfter = 5;
  for (let i = 0; i < 20; i++) {
    edit(second, second.text.replace('slide 1.', `slide 1. w${i}`));
    await second.sync();
    await first.receive();
  }
  assert.ok(rows(server, 'SELECT oldest FROM talks')[0].oldest > 1);
  ann.fetch = fetch;
  await settle(first, second);
  same(['Words not yet sent', 'w0', 'w19'], first, second);
});

test('a newer version of the app that merges in another way opens the talk, and the older one never writes to it afterwards', async (t) => {
  const newer = await appWith(t, { 'sync/protocol.ts': ['FORMAT = 1', 'FORMAT = 2'] });
  const server = await syncServer(t, {}, { start: newer.start });
  const [ann, ben] = [await server.person('ann'), await server.person('ben', { app: newer })];
  const first = await ann.create(DECK);
  await first.share(ben.id, 'editor', ben.key.publicKey);
  replaceWords(first, 0, 'Words of the older version');
  await first.sync();
  const second = await ben.open(first.id);
  assert.equal(second.text, first.text);
  await first.write('comments', bytes('a comment'));
  await second.sync();
  assert.equal(textOf(await second.read('comments')), 'a comment');

  replaceWords(second, 1, 'Words of the newer version');
  await second.sync();
  const stored = () => Object.values(rows(server, 'SELECT n, format FROM talks')[0]);
  const [n, format] = stored();
  assert.equal(format, 2);
  replaceWords(first, 2, 'Words not yet sent');
  for (let i = 0; i < 2; i++) {
    await assert.rejects(first.sync(), NewerFormat);
    await assert.rejects(first.send(), NewerFormat);
    await assert.rejects(first.write('comments', bytes('another comment')), NewerFormat);
  }
  assert.deepEqual(stored(), [n, format]);
  assert.equal(first.unsent, true);
  assert.ok(first.text.includes('Words not yet sent'));
  await assert.rejects(ann.open(first.id), NewerFormat);
});

test('a device learns from the head of a part alone that a newer version of the app has written to the talk', async (t) => {
  const newer = await appWith(t, { 'sync/protocol.ts': ['FORMAT = 1', 'FORMAT = 2'] });
  const server = await syncServer(t, {}, { start: newer.start });
  const [ann, ben] = [await server.person('ann'), await server.person('ben', { app: newer })];
  const first = await ann.create(DECK);
  await first.share(ben.id, 'editor', ben.key.publicKey);
  await (await ben.open(first.id)).write('comments', bytes('a comment'));
  await assert.rejects(first.receive(), NewerFormat);
  assert.equal(first.text, DECK);
});

test('a talk is not closed for its people by a change or a head in a format that the server does not know', async (t) => {
  const { ann, first, second } = await shared(t);
  for (const format of [0, 2, 255]) {
    const box = Uint8Array.of(format, ...randomBytes(40));
    const change = `talks/${first.id}/changes?client=${toBase64Url(randomBytes(12))}&seq=1&base=${first.version}`;
    await assert.rejects(ann.request('POST', change, box), code(400, 'invalid'));
    const part = `talks/${first.id}/parts/${toBase64Url(randomBytes(16))}?was=`;
    await assert.rejects(ann.request('PUT', part, undefined, { 'x-head': toBase64Url(box) }), code(400, 'invalid'));
  }
  replaceWords(first, 0, 'Words after them');
  await settle(first, second);
  same(['Words after them'], first, second, await ann.open(first.id));
});

const addTo = (talk, slide, word) => {
  const at = talk.text.indexOf('.</p>', talk.text.indexOf(`<h2>Slide ${slide}</h2>`));
  talk.change([{ start: at, end: at, text: ` ${word}` }]);
};

test('an edit that was sent again after a conflict is in the talk once after an older state of the device is put back', async (t) => {
  const { first, second } = await shared(t);
  replaceWords(second, 0, 'Theirs');
  await second.sync();
  replaceWords(first, 0, 'Mine');
  const at = first.text.indexOf('Words of slide 1');
  first.change([{ start: at, end: at, text: 'Once ' }]);
  assert.equal(await first.send(), true);
  const older = stateOf(first);
  await settle(first, second);
  same(['Theirs', 'Once '], first, second);
  const again = startedFrom(first, older);
  await settle(again, second);
  same(['Theirs', 'Once '], again, second);
  assert.equal(again.asides.length, 1);
  for (const word of ['Mine', 'Once ']) assert.equal(count(again.asides[0].mine, word), 1, word);
});

for (const isSent of [false, true])
  for (const way of ['followed', 'loaded', 'loaded after the talk was rewritten'])
    test(`edits that were sent after an older state of the device are in the talk once after it is put back, ${isSent ? 'with a change under way' : 'with no change under way'}, ${way}`, async (t) => {
      const { ann, first, second } = await shared(t);
      if (isSent) {
        addTo(first, 0, 'sent');
        first.device.takeOff();
      }
      addTo(first, 1, 'once');
      addTo(first, 2, 'also');
      const older = stateOf(first);
      if (way === 'loaded after the talk was rewritten') first.foldAfter = 1;
      await settle(first, second);
      addTo(first, 3, 'later');
      await settle(first, second);
      const { text } = first;
      const again = startedFrom(first, older);
      addTo(again, 4, 'typed');
      if (way === 'loaded') await again.alone(() => again.load());
      await settle(again, second);
      same([], again, second, await ann.open(first.id));
      assert.equal(again.text, text);
      assert.equal(again.asides.length, 1);
      for (const word of ['once', 'also', 'typed']) assert.equal(count(again.asides[0].mine, word), 1, word);
      addTo(again, 4, 'anew');
      await settle(again, second);
      assert.equal(second.text, text.replace('Words of slide 4', 'Words of slide 4 anew'));
      assert.equal(again.asides.length, 1);
    });

const ROUNDS = 4;
for (const isSamePlace of [false, true])
  for (const way of ['in turn', 'at the same time', 'without a connection'])
    test(`two devices that were started from one state have one text with each word once, ${isSamePlace ? 'typed at the same place' : 'typed at other places'}, ${way}`, async (t) => {
      const { ann, first, second } = await shared(t);
      const other = startedFrom(first);
      const pair = [first, other];
      const words = [];
      const type = (talk, word) => {
        addTo(talk, isSamePlace ? 0 : pair.indexOf(talk), word);
        words.push({ talk, word });
      };
      for (let round = 0; round < ROUNDS; round++) {
        for (const [i, talk] of pair.entries()) {
          type(talk, `w${round}${i}`);
          if (way === 'in turn') await talk.sync();
        }
        if (way === 'at the same time') await Promise.all(pair.map((talk) => talk.sync()));
      }
      await settle(first, other, second);
      same([], first, other, second, await ann.open(first.id));
      const inTalk = words.map(({ word }) => count(first.text, word));
      t.diagnostic(`${inTalk.join(' ')}, asides ${pair.map(({ asides }) => asides.length).join(' ')}`);
      for (const [i, { talk, word }] of words.entries()) {
        const inAsides = talk.asides.some(({ mine }) => mine.includes(word));
        assert.equal(inTalk[i] + Number(inAsides), 1, word);
      }
      const asides = pair.map((talk) => talk.asides.length);
      assert.ok(asides[0] + asides[1] <= 2, `${asides} asides`);
      for (let round = ROUNDS; round < 2 * ROUNDS; round++) for (const [i, talk] of pair.entries()) type(talk, `w${round}${i}`);
      await settle(first, other, second);
      same(
        words.slice(2 * ROUNDS).map(({ word }) => word),
        first,
        other,
        second,
      );
      assert.deepEqual(
        pair.map((talk) => talk.asides.length),
        asides,
      );
    });

test('edits that were not sent before the data of a device was copied to another one are in the talk once', async (t) => {
  const { first, second } = await shared(t);
  addTo(first, 0, 'once');
  const other = startedFrom(first);
  await Promise.all([first.sync(), other.sync()]);
  await settle(first, other, second);
  same(['once'], first, other, second);
});

test('a change is sent under one identifier when the device takes a new one while the change is encrypted', async (t) => {
  const { server, first, second } = await shared(t);
  const other = startedFrom(first);
  addTo(other, 1, 'theirs');
  await other.sync();
  const { client } = first.device;
  const { sealed } = first;
  first.sealed = async (flight) => {
    first.sealed = sealed;
    const box = await first.sealed(flight);
    await first.receive();
    return box;
  };
  addTo(first, 0, 'mine');
  await first.send();
  assert.notEqual(first.device.client, client);
  addTo(first, 2, 'later');
  await settle(first, other, second);
  same(['theirs', 'later'], first, other, second);
  assert.equal(first.asides.length, 1);
  assert.equal(rows(server, 'SELECT * FROM changes').length, 2);
});
