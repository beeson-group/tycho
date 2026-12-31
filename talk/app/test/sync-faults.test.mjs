import assert from 'node:assert/strict';
import test from 'node:test';
import { toBase64Url } from '../../src/sync/seal.ts';
import { bytes, code, DECK, postChange, replaceWords, rows, settle, shared, textOf } from './helpers/sync.mjs';

const differs = code(0, 'differs');

test('a part whose head cannot be opened is left out by every device, and is written again', async (t) => {
  const { ann, ben, first, second } = await shared(t);
  await first.write('comments', bytes('a comment'));
  const { key } = first;
  const parts = [
    [await key.partId('name'), 'AQAA'],
    [await key.partId('cover'), toBase64Url(Uint8Array.of(1, 7))],
    [await key.partId('versions/1'), toBase64Url(await key.seal(`head ${await key.partId('versions/1')}`, bytes('null')))],
    [await key.partId('notes'), toBase64Url(await key.seal(`head ${await key.partId('notes')}`, bytes('{"name":"comments","was":"","gone":true}')))],
  ];
  for (const [id, head] of parts) await ben.request('PUT', `talks/${first.id}/parts/${id}?was=`, undefined, { 'x-head': head });
  replaceWords(second, 0, 'Words after them');
  await settle(first, second);
  const opened = await ann.open(first.id);
  for (const talk of [first, second, opened]) {
    assert.ok(talk.text.includes('Words after them'));
    assert.deepEqual([...talk.parts.keys()].sort(), ['comments', 'index.html']);
    assert.equal(textOf(await talk.read('comments')), 'a comment');
  }
  await first.write('name', bytes('Halo orbits'));
  await second.sync();
  assert.equal(textOf(await second.read('name')), 'Halo orbits');
});

test('a change whose content has another form is passed over by every device', async (t) => {
  const { ann, first, second } = await shared(t);
  for (const content of [null, [], { patches: [] }, { sum: '0', patches: [], restores: 7 }, { sum: '0', patches: [], restores: [[7, 7]] }])
    await postChange(ann, first, content);
  replaceWords(second, 1, 'Words after it');
  await settle(first, second);
  assert.equal(first.text, DECK.replace('Words of slide 1', 'Words after it'));
  assert.equal((await ann.open(first.id)).text, first.text);
});

test('a change that the server dropped is sent again by its author, after another device has noticed it', async (t) => {
  const { server, ben, first, second } = await shared(t);
  replaceWords(second, 5, 'Words of Ben');
  replaceWords(first, 0, 'Dropped words');
  await first.sync();
  rows(server, 'DELETE FROM changes');
  replaceWords(first, 1, 'Later words');
  await first.sync();
  await settle(first, second);
  for (const talk of [first, second, await ben.open(first.id)])
    assert.equal(
      talk.text,
      ['Dropped words', 'Later words'].reduce((text, words, i) => text.replace(`Words of slide ${i}`, words), DECK).replace('Words of slide 5', 'Words of Ben'),
    );
});

test('a change that the server dropped after two devices had received it is sent again', async (t) => {
  const { server, ben, first, second } = await shared(t);
  replaceWords(first, 0, 'Dropped words');
  await settle(first, second);
  rows(server, 'DELETE FROM changes');
  const opened = await ben.open(first.id);
  assert.equal(opened.text, DECK);
  replaceWords(opened, 1, 'Later words');
  await settle(first, second, opened);
  const text = DECK.replace('Words of slide 0', 'Dropped words').replace('Words of slide 1', 'Later words');
  for (const talk of [first, second, opened, await ben.open(first.id)]) assert.equal(talk.text, text);
});

test('a change that was changed on the way once is received after the talk was loaded again', async (t) => {
  const { ben, first, second } = await shared(t);
  const { fetch } = ben;
  let dropped = false;
  ben.fetch = async (url, init) => {
    const answer = await fetch(url, init);
    if (dropped || !url.includes('/changes?')) return answer;
    dropped = true;
    const feed = await answer.json();
    return new Response(JSON.stringify({ ...feed, changes: feed.changes.slice(1) }));
  };
  for (const slide of [0, 1]) {
    replaceWords(first, slide, `Edit ${slide}`);
    await first.sync();
  }
  await second.receive();
  assert.equal(dropped, true);
  assert.equal(second.text, first.text);
});

test('a device notices that the server gives older content of a part, and keeps the text in sync', async (t) => {
  const { server, first, second } = await shared(t);
  const id = await first.key.partId('comments');
  const rowsOf = () => [
    rows(server, 'SELECT * FROM parts WHERE id = ?', id)[0],
    rows(server, 'SELECT * FROM pieces WHERE file = (SELECT file FROM parts WHERE id = ?)', id)[0],
  ];
  await first.write('comments', bytes('older comment'));
  const [part, piece] = rowsOf();
  await first.write('comments', bytes('newer comment'));
  await settle(first, second);
  const insert = (table, row) =>
    rows(
      server,
      `INSERT OR REPLACE INTO ${table} (${Object.keys(row).join()}) VALUES (${Object.keys(row)
        .map(() => '?')
        .join()})`,
      ...Object.values(row),
    );
  insert('pieces', piece);
  insert('parts', part);
  await assert.rejects(second.read('comments'), differs);
  const [{ n }] = rows(server, 'SELECT n FROM talks');
  const [{ run }] = rows(server, 'SELECT run FROM runs ORDER BY n DESC');
  insert('parts', { ...part, n: n + 1, version: `${run}.${n + 1}` });
  rows(server, 'UPDATE talks SET n = n + 1');
  rows(server, 'UPDATE runs SET n = n + 1 WHERE run = ?', run);
  replaceWords(first, 0, 'Later words');
  await assert.rejects(first.sync(), differs);
  await assert.rejects(second.sync(), differs);
  await settle(first, second);
  assert.ok(second.text.includes('Later words'));
  for (const talk of [first, second]) await assert.rejects(talk.read('comments'), differs);
});
