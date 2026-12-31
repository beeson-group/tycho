import assert from 'node:assert/strict';
import test from 'node:test';
import { parseVersion } from '../../src/session/protocol.ts';
import { randomBytes, TalkKey, toBase64Url } from '../../src/sync/seal.ts';
import { bytes, DECK, settle, syncServer, textOf, together } from './helpers/sync.mjs';

async function shared(t) {
  const server = await syncServer(t);
  const [ann, ben] = [await server.person('ann'), await server.person('ben')];
  const [first, second] = await together(ann, ben);
  await settle(first, second);
  return { server, ann, ben, first, second };
}

const replaceWords = (talk, slide, words) => talk.edit(talk.text.replace(`Words of slide ${slide}`, words));

const postChange = async (account, talk, content) => {
  const client = toBase64Url(randomBytes(12));
  const { n } = parseVersion(talk.version);
  await account.request(
    'POST',
    `talks/${talk.id}/changes?client=${client}&seq=1&base=${talk.version}`,
    await talk.key.seal(`change ${client} 1 ${n}`, bytes(JSON.stringify(content))),
  );
};

test('a part whose head cannot be opened is left out by every device, and is written again', async (t) => {
  const { ann, ben, first, second } = await shared(t);
  await first.write('comments', bytes('a comment'));
  const { key } = first;
  const parts = [
    [await key.partId('name'), 'AAAA'],
    [await key.partId('cover'), toBase64Url(Uint8Array.of(7, 7))],
    [await key.partId('versions/1'), toBase64Url(await key.seal(`head ${await key.partId('versions/1')}`, bytes('null')))],
    [await key.partId('notes'), toBase64Url(await key.seal(`head ${await key.partId('notes')}`, bytes('{"name":"comments","gone":true}')))],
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
  for (const content of [null, [], { patches: [], restores: 7 }, { patches: [], restores: [[7, 7]] }])
    await postChange(ann, first, content);
  replaceWords(second, 1, 'Words after it');
  await settle(first, second);
  assert.equal(first.text, DECK.replace('Words of slide 1', 'Words after it'));
  assert.equal((await ann.open(first.id)).text, first.text);
});
