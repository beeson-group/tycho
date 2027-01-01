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
  for (const content of [null, [], { patches: [] }, { patches: {} }, { sum: 7, patches: [] }, { patches: [{ start: 1, end: 0, text: 'w' }] }])
    await postChange(ann, first, content);
  replaceWords(second, 1, 'Words after it');
  await settle(first, second);
  assert.equal(first.text, DECK.replace('Words of slide 1', 'Words after it'));
  assert.equal((await ann.open(first.id)).text, first.text);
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
