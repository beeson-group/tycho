import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import { NewerFormat, randomBytes, toBase64Url } from '../../src/sync/seal.ts';
import { nearOf } from '../../src/sync/place.ts';
import {
  appWith,
  bytes,
  code,
  connection,
  count,
  DECK,
  OTHER_ORDER,
  postChange,
  replaceWords,
  rows,
  settle,
  shared,
  syncServer,
  textOf,
} from './helpers/sync.mjs';

const MINUTE = 60_000;
const decksWritten = (...links) => links.flatMap(({ asked }) => asked).filter((path) => path.startsWith('PUT parts/')).length;

const wrong = (text, words, by) => {
  const start = text.indexOf(words);
  const patches = [{ start, end: start + words.length, text: by }];
  return { sum: '3-00000000', patches, near: nearOf(text, patches) };
};

const same = (words, ...talks) => {
  for (const talk of talks) {
    assert.equal(talk.text, talks[0].text);
    for (const word of words) assert.equal(count(talk.text, word), 1, word);
  }
};

test('a change with a wrong checksum is passed by every device with its words, and a new device opens the talk', async (t) => {
  const [a, b] = [connection(), connection()];
  const { server, ann, ben, first, second } = await shared(t, { ann: a, ben: b });
  await postChange(ann, first, wrong(DECK, 'Words of slide 0', 'Words by nobody'));
  replaceWords(first, 1, 'Words of Ann');
  replaceWords(second, 2, 'Words of Ben');
  await settle(first, second);
  const all = ['Words by nobody', 'Words of Ann', 'Words of Ben'];
  same(all, first, second, await ben.open(first.id));
  assert.equal(count(first.text, 'Words of slide 0'), 0);
  assert.equal(decksWritten(a, b), 1);
  assert.ok(rows(server, 'SELECT upto FROM talks')[0].upto > 1);
  replaceWords(second, 3, 'Words after it');
  await settle(first, second);
  same([...all, 'Words after it'], first, second, await ann.open(first.id));
});

test('a device whose own text is wrong loads the talk again with its unsent edits, and the talk is not rewritten', async (t) => {
  const [a, b] = [connection(), connection()];
  const { first, second } = await shared(t, { ann: a, ben: b });
  second.order.authority.text = second.text.replace('Words of slide 5', 'Another text');
  second.order.sums.set(second.order.n, '3-00000000');
  replaceWords(second, 2, 'Words not yet sent');
  replaceWords(first, 0, 'Words of Ann');
  await first.sync();
  await second.receive();
  assert.equal(second.unsent, true);
  await settle(first, second);
  same(['Words not yet sent', 'Words of Ann', 'Words of slide 5'], first, second);
  assert.equal(decksWritten(a, b), 0);
});

test('two devices that repair a talk at the same time end with one text', async (t) => {
  const repairs = [];
  const { promise, resolve } = Promise.withResolvers();
  const held = (name) => async (url, init) => {
    if (init.method === 'PUT' && url.includes('/pieces/')) {
      repairs.push(name);
      if (new Set(repairs).size === 2) resolve();
      await promise;
    }
    return fetch(url, init);
  };
  const { ann, ben, first, second } = await shared(t);
  ann.fetch = held('ann');
  ben.fetch = held('ben');
  await postChange(ann, first, wrong(DECK, 'Words of slide 0', 'Words by nobody'));
  replaceWords(first, 1, 'Words of Ann');
  replaceWords(second, 2, 'Words of Ben');
  await Promise.all([first.sync(), second.sync()]);
  assert.deepEqual(new Set(repairs), new Set(['ann', 'ben']));
  await settle(first, second);
  same(['Words by nobody', 'Words of Ann', 'Words of Ben'], first, second, await ben.open(first.id));
});

test('a viewer goes on after a change with a wrong checksum without writing, and follows after the repair', async (t) => {
  const { ann, ben, first } = await shared(t);
  await first.unshare(ben.id);
  await first.share(ben.id, 'viewer', ben.key.publicKey);
  const { fetch } = ben;
  const written = [];
  ben.fetch = (url, init) => {
    if (init.method !== 'GET') written.push(url);
    return fetch(url, init);
  };
  const seen = await ben.open(first.id);
  await postChange(ann, first, wrong(DECK, 'Words of slide 0', 'Words by nobody'));
  await seen.sync();
  same(['Words by nobody'], seen, await ben.open(first.id));
  replaceWords(first, 1, 'Words of Ann');
  await first.sync();
  await seen.sync();
  same(['Words by nobody', 'Words of Ann'], first, seen);
  replaceWords(first, 2, 'Words after the repair');
  await first.sync();
  await seen.sync();
  same(['Words by nobody', 'Words of Ann', 'Words after the repair'], first, seen);
  assert.deepEqual(written, []);
});

test('what a device wrote with a wrong text is kept after this device is gone, and the words of others stay', async (t) => {
  const { ben, first, second } = await shared(t);
  replaceWords(second, 3, 'Words of Ben');
  await settle(first, second);
  const { order } = first;
  order.authority.text = order.text.replace('Words of slide 0', 'Quite another beginning');
  order.sums.set(order.n, '3-00000000');
  first.replica.base = first.replica.mine = order.text;
  first.edit(first.text.replace('Words of slide 4', 'Confirmed words').replace('Words of Ben', 'Words of Ben and Ann').replace(' of slide 5', ''));
  assert.equal(await first.send(), true);
  await second.sync();
  same(['Confirmed words', 'Words of Ben and Ann', 'Words of slide 0'], second, await ben.open(first.id));
  assert.equal(count(second.text, 'Words of slide 4'), 0);
  assert.ok(second.text.includes('<p>Words.</p>'));
});

const lastRow = 'n = (SELECT max(n) FROM changes)';
const OWN = 'forty-five letters that no other device has. ';
const withOwnText = (talk) => {
  talk.order.authority.text = talk.text.replace('Words of slide 0', `${OWN}Words of slide 0`);
  talk.order.sums.set(talk.order.n, '3-00000000');
  talk.replica.base = talk.replica.mine = talk.order.text;
};

test('a word typed after letters that no other device has is put into the same paragraph once the device has the text of the talk', async (t) => {
  const { ann, first, second } = await shared(t);
  withOwnText(second);
  second.edit(second.text.replace(OWN, `${OWN}alpha `));
  await settle(first, second);
  await settle(first, second);
  const text = DECK.replace('Words of slide 0', 'alpha Words of slide 0');
  for (const talk of [first, second, await ann.open(first.id)]) assert.equal(talk.text, text);
});

test('a word without a known place waits for its device, and goes to the end of the nearest text element after two minutes', async (t) => {
  const [a, b] = [connection(), connection()];
  const { ann, first, second } = await shared(t, { ann: a, ben: b });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  withOwnText(second);
  second.edit(second.text.replace(OWN, `${OWN}alpha `));
  assert.equal(await second.send(), true);
  for (let i = 0; i < 2; i++) {
    await first.sync();
    assert.equal(first.text, DECK);
    assert.equal(decksWritten(a), 0);
    t.mock.timers.tick(MINUTE);
  }
  await first.sync();
  await first.sync();
  assert.equal(decksWritten(a), 1);
  const text = DECK.replace('Slide 1<', 'Slide 1 alpha<');
  await settle(first, second);
  for (const talk of [first, second, await ann.open(first.id)]) assert.equal(talk.text, text);
});

test('a word that was typed on one of two slides with the same words goes back to this slide', async (t) => {
  const server = await syncServer(t);
  const [ann, ben] = [await server.person('ann'), await server.person('ben')];
  const twins = DECK.replace('Words of slide 1', 'The same long sentence is on two slides of this talk, and it ends here').replace(
    'Words of slide 3',
    'The same long sentence is on two slides of this talk, and it ends here',
  );
  const first = await ann.create(twins);
  await first.share(ben.id, 'editor', ben.key.publicKey);
  const second = await ben.open(first.id);
  second.order.authority.text = second.text.replace('Words of slide 0', OWN.repeat(20));
  second.order.sums.set(second.order.n, '3-00000000');
  second.replica.base = second.replica.mine = second.order.text;
  const at = second.text.indexOf('ends here') + 'ends here'.length;
  second.edit(`${second.text.slice(0, at)} alpha${second.text.slice(at)}`);
  await settle(first, second);
  await settle(first, second);
  const there = twins.indexOf('ends here') + 'ends here'.length;
  for (const talk of [first, second]) assert.equal(talk.text, `${twins.slice(0, there)} alpha${twins.slice(there)}`);
});

test('a word that two devices already have is not added again when the server has lost it and another word is typed beside it', async (t) => {
  for (const isReceived of [true, false]) {
    const { server, ann, first, second } = await shared(t);
    first.edit(first.text.replace('slide 0.', 'slide 0 alpha.'));
    await first.sync();
    if (isReceived) await second.receive();
    rows(server, `DELETE FROM changes WHERE ${lastRow}`);
    first.edit(first.text.replace('alpha.', 'alpha beta.'));
    await first.sync();
    const opened = await ann.open(first.id);
    await settle(first, second, opened);
    await settle(first, second, opened);
    for (const talk of [first, second, opened, await ann.open(first.id)]) assert.equal(talk.text, DECK.replace('slide 0.', 'slide 0 alpha beta.'));
  }
});

const sentAgain = async (t, sent) => {
  const { server, ann, first, second } = await shared(t);
  replaceWords(second, 1, 'Words of Ben');
  await settle(first, second);
  const copy = await server.copy();
  replaceWords(first, 0, 'Words of Ann');
  await sent(async () => assert.equal(await first.send(), true));
  await server.putBack(copy);
  for (let i = 0; i < 3; i++) await first.sync();
  assert.equal(first.unsent, false);
  await settle(first, second);
  same(['Words of Ann', 'Words of Ben'], first, second, await ann.open(first.id));
  assert.equal(rows(server, 'SELECT count(*) AS n FROM changes')[0].n, 2);
};

test('a change that was stored but never received is sent again after an older copy of the server was put back', (t) => sentAgain(t, (send) => send()));

test('a change is sent again after the server lost its power between the answer and the flush', async (t) => {
  const { fsync } = fs;
  const open = () => {
    fs.fsync = fsync;
    syncBuiltinESMExports();
  };
  t.after(open);
  await sentAgain(t, async (send) => {
    const waiting = [];
    fs.fsync = (...flush) => waiting.push(flush);
    syncBuiltinESMExports();
    await send();
    while (!waiting.length) await new Promise((next) => setTimeout(next, 5));
    open();
    for (const flush of waiting) fsync(...flush);
  });
});

test('a talk is rewritten and read at most once a minute by each device while changes without a place keep coming', async (t) => {
  const [a, b] = [connection(), connection()];
  const { server, ann, ben, first, second } = await shared(t, { ann: a, ben: b });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const minutes = 10;
  const loads = [a, b].map((link) => link.asked.filter((path) => path.startsWith('GET parts/')).length);
  const words = Array.from({ length: 60 }, (_, i) => `word${i}x`);
  for (const word of words) {
    await postChange(ann, first, { sum: '3-00000000', patches: [{ start: 0, end: 0, text: ` ${word}` }] });
    await Promise.all([first.sync(), second.sync()]);
    t.mock.timers.tick((minutes * MINUTE) / words.length);
  }
  for (const [i, link] of [a, b].entries()) {
    assert.ok(decksWritten(link) <= minutes + 1, `${decksWritten(link)} rewrites`);
    const read = link.asked.filter((path) => path.startsWith('GET parts/')).length - loads[i];
    assert.ok(read <= minutes + 1, `${read} reads of the whole text`);
  }
  assert.ok(decksWritten(a, b) >= minutes / 5, `${decksWritten(a, b)} rewrites`);
  const added = rows(server, 'SELECT count(*) AS n FROM changes')[0].n - words.length;
  assert.ok(added <= 2 * minutes, `${added} empty changes`);
  for (let i = 0; i < 3; i++) {
    await settle(first, second);
    t.mock.timers.tick(MINUTE);
  }
  replaceWords(first, 1, 'Words of Ann');
  replaceWords(second, 2, 'Words of Ben');
  await settle(first, second);
  same(['Words of Ann', 'Words of Ben', ...words], first, second, await ben.open(first.id));
});

test('a repair that is refused is tried again after a minute', async (t) => {
  const { ann, ben, first, second } = await shared(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  await postChange(ann, first, wrong(DECK, 'Words of slide 0', 'Words by nobody'));
  let refused = 0;
  const { fetch } = ann;
  ann.fetch = (url, init) => {
    if (init.method !== 'PUT' || !url.includes('/parts/') || refused === 2) return fetch(url, init);
    refused++;
    return new Response(JSON.stringify({ code: 'changed' }), { status: 409 });
  };
  for (let i = 0; i < 3; i++) await first.sync();
  assert.equal(refused, 1);
  for (let i = 0; i < 2; i++) {
    t.mock.timers.tick(MINUTE);
    await first.sync();
  }
  const { version } = first.parts.get('index.html');
  await second.sync();
  assert.equal(second.parts.get('index.html').version, version);
  assert.equal(refused, 2);
  same(['Words by nobody'], first, second, await ben.open(first.id));
});

test('a talk that was rewritten over a change with an older base is opened by a new device, and all end with one text', async (t) => {
  const { server, ben, first, second } = await shared(t);
  replaceWords(first, 1, 'Words of Ann');
  await first.send();
  await first.receive();
  replaceWords(second, 0, 'Words typed meanwhile');
  await second.send();
  const [{ n, base }] = rows(server, 'SELECT n, base FROM changes ORDER BY n DESC');
  rows(server, 'UPDATE changes SET base = ? WHERE n = ?', n - 1, n);
  first.foldAfter = 1;
  await first.fold();
  first.foldAfter = Infinity;
  rows(server, 'UPDATE changes SET base = ? WHERE n = ?', base, n);
  assert.equal(rows(server, 'SELECT upto FROM talks')[0].upto, n - 1);
  const opened = await ben.open(first.id);
  replaceWords(opened, 2, 'Words of a new device');
  await settle(first, second, opened);
  same(['Words typed meanwhile', 'Words of Ann', 'Words of a new device'], first, second, opened, await ben.open(first.id));
});

const atOnce = async (first, second, i) => {
  for (const [talk, name] of [
    [first, 'Ann'],
    [second, 'Ben'],
  ]) {
    talk.edit(talk.text.replace('.</p>', ` ${name}${i}.</p>`));
    await talk.send();
  }
};

test('a newer version of the app that merges in another way opens the talk, and the older one never writes to it afterwards', async (t) => {
  const newer = await appWith(t, { ...OTHER_ORDER, 'sync/protocol.ts': ['FORMAT = 1', 'FORMAT = 2'] });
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

test('two versions of the app that merge in another way under one format still end with one text', async (t) => {
  const server = await syncServer(t);
  const other = await appWith(t, OTHER_ORDER);
  const [a, b] = [connection(), connection()];
  const [ann, ben] = [await server.person('ann', a), await server.person('ben', { app: other, ...b })];
  const first = await ann.create(DECK);
  await first.share(ben.id, 'editor', ben.key.publicKey);
  const second = await ben.open(first.id);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const words = [];
  for (let i = 0; i < 12; i++) {
    await atOnce(first, second, i);
    words.push(`Ann${i}`, `Ben${i}`);
    await Promise.all([first.sync(), second.sync()]);
    t.mock.timers.tick(MINUTE / 4);
  }
  for (let i = 0; i < 4; i++) {
    await settle(first, second);
    t.mock.timers.tick(MINUTE);
  }
  assert.equal(first.text, second.text);
  assert.equal((await ann.open(first.id)).text, first.text);
  assert.equal((await ben.open(first.id)).text, first.text);
  for (const word of words) assert.equal(first.text.match(new RegExp(`${word}\\b`, 'g'))?.length, 1, word);
  assert.ok(decksWritten(a, b) <= 14, `${decksWritten(a, b)} rewrites`);
});

test('a device whose text differs from the rewritten one follows it, also when nobody types afterwards', async (t) => {
  const server = await syncServer(t);
  const [ann, ben] = [await server.person('ann'), await server.person('ben', { app: await appWith(t, OTHER_ORDER) })];
  const first = await ann.create(DECK);
  await first.share(ben.id, 'editor', ben.key.publicKey);
  const second = await ben.open(first.id);
  await atOnce(first, second, 0);
  await settle(first, second);
  assert.notEqual(first.text, second.text);
  replaceWords(first, 1, 'Words of Ann');
  await settle(first, second);
  await settle(first, second);
  same(['Ann0', 'Ben0', 'Words of Ann'], first, second, await ann.open(first.id));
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

test('a change that is refused as too old and is in a conflict afterwards is sent again', async (t) => {
  const { first, second } = await shared(t);
  replaceWords(first, 0, 'Mine');
  replaceWords(second, 0, 'Theirs');
  second.foldAfter = 1;
  await second.sync();
  await second.sync();
  assert.equal(await first.send(), false);
  await settle(first, second);
  assert.equal(first.text, second.text);
  assert.equal(count(second.text, 'Mine'), 1);
});

test('newer edits that two devices send again at the same time are in the talk once', async (t) => {
  const { server, ann, ben, first, second } = await shared(t);
  const older = await server.copy();
  replaceWords(first, 0, 'Words after the copy');
  await settle(first, second);
  await server.putBack(older);
  const { promise, resolve } = Promise.withResolvers();
  const answers = [];
  for (const account of [ann, ben]) {
    const { fetch } = account;
    account.fetch = async (url, init) => {
      if (!url.includes('&newest')) return fetch(url, init);
      if (answers.push(account.id) === 2) resolve();
      await promise;
      const answer = await fetch(url, init);
      answers.push(answer.status);
      return answer;
    };
  }
  await Promise.all([first.receive(), second.receive()]);
  assert.deepEqual(answers.slice(2, 4).sort(), [200, 409]);
  await settle(first, second);
  same(['Words after the copy'], first, second, await ann.open(first.id));
  assert.equal(first.text, DECK.replace('Words of slide 0', 'Words after the copy'));
});

test('a server that names another part as the deck does not change the text of a device', async (t) => {
  const { server, ann, first } = await shared(t);
  await first.write('comments', bytes(`[]\n${DECK.replace('Words of slide 0', 'Words of another part')}`));
  rows(server, 'UPDATE talks SET deck = ?', await first.key.partId('comments'));
  await assert.rejects(ann.open(first.id), code(0, 'differs'));
  rows(server, 'UPDATE talks SET oldest = n');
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
    second.edit(second.text.replace('slide 1.', `slide 1. w${i}`));
    await second.sync();
    await first.receive();
  }
  assert.ok(rows(server, 'SELECT oldest FROM talks')[0].oldest > 1);
  ann.fetch = fetch;
  await settle(first, second);
  same(['Words not yet sent', 'w0', 'w19'], first, second);
});

test('a device that was away while more than 1,000 others wrote sends nothing again', async (t) => {
  const { server, ann, first, second } = await shared(t);
  replaceWords(first, 0, 'Words of Ann');
  await settle(first, second);
  const restores = Array.from({ length: 1000 }, () => [toBase64Url(randomBytes(12)), 1]);
  await postChange(ann, first, { sum: second.order.sumAt(second.order.n), patches: [], restores });
  second.foldAfter = 1;
  for (let i = 0; i < 3; i++) {
    second.edit(second.text.replace('slide 1.', `slide 1. w${i}`));
    await second.sync();
  }
  const [{ n, oldest }] = rows(server, 'SELECT n, oldest FROM talks');
  assert.ok(oldest > first.order.n);
  await first.sync();
  assert.equal(rows(server, 'SELECT n FROM talks')[0].n, n);
  same(['Words of Ann', 'w0', 'w2'], first, second);
});

test('a device that missed a change does not rewrite the talk before it has loaded it again', async (t) => {
  const [a, b] = [connection(), connection()];
  const { ben, first, second } = await shared(t, { ann: a, ben: b });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { fetch } = ben;
  let missed = 0;
  ben.fetch = async (url, init) => {
    const answer = await fetch(url, init);
    if (missed === 2 || !/\/changes\?past=.*&wait=/.test(url)) return answer;
    const feed = await answer.json();
    if (feed.changes.length > 1) missed++;
    return new Response(JSON.stringify({ ...feed, changes: feed.changes.slice(feed.changes.length > 1 ? 1 : 0) }));
  };
  second.foldAfter = 1;
  for (const slide of [0, 2]) {
    for (const i of [slide, slide + 1]) {
      replaceWords(first, i, `Edit ${i}`);
      await first.sync();
    }
    await second.receive();
  }
  assert.equal(missed, 2);
  assert.ok(!second.text.includes('Edit 2'));
  replaceWords(second, 4, 'Words of Ben');
  await second.sync();
  await second.sync();
  assert.equal(decksWritten(a, b), 0);
  t.mock.timers.tick(MINUTE);
  await settle(first, second);
  same(['Edit 0', 'Edit 1', 'Edit 2', 'Edit 3', 'Words of Ben'], first, second, await ben.open(first.id));
});

test('a device tells that the server keeps dropping what it sends again, and keeps its text', async (t) => {
  const { server, ann, first, second } = await shared(t);
  const older = await server.copy();
  replaceWords(first, 0, 'Words after the copy');
  await settle(first, second);
  const { text } = first;
  await server.putBack(older);
  const { fetch } = ann;
  let dropped = 0;
  ann.fetch = async (url, init) => {
    const answer = await fetch(url, init);
    if (url.includes('&newest')) dropped++;
    rows(server, 'DELETE FROM changes');
    return answer;
  };
  await assert.rejects(first.receive(), code(0, 'differs'));
  assert.equal(dropped, 10);
  assert.equal(first.text, text);
  ann.fetch = fetch;
  await settle(first, second);
  same(['Words after the copy'], first, second, await ann.open(first.id));
});
