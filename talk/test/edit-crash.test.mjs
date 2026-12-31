import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Journal } from '../src/edit/journal.ts';
import { Replica } from '../theme/edit.mjs';
import { DECK, post, startEdit, stopEdit, talkFolder, until } from './helpers/session.mjs';

const AUTHORS = [
  { name: 'Ann', after: 'First slide' },
  { name: 'Ben', after: 'Second slide' },
];

async function enter(edit, author) {
  const { name, person, token, replica } = author;
  const hello = (await post(edit.port, `${edit.base}.session/hello`, { name, person, token, was: replica?.client })).json();
  if (replica) {
    replica.resync(hello.text, hello.v, hello.applied);
    replica.rebind(hello.client);
  } else author.replica = new Replica(hello.client, hello.text, hello.v);
  Object.assign(author, { person: hello.person, token: hello.token, typed: author.typed ?? '' });
  return hello;
}

async function catchUp(edit, author) {
  const { replica, token } = author;
  const answer = (await post(edit.port, `${edit.base}.session/hello`, { name: author.name, person: author.person, token, v: replica.version })).json();
  replica.receiveAll(answer.ops);
}

async function write(edit, author, letters) {
  await catchUp(edit, author);
  const { replica } = author;
  const at = replica.mine.indexOf(author.after + author.typed) + author.after.length + author.typed.length;
  replica.edit(replica.mine.slice(0, at) + letters + replica.mine.slice(at));
  author.typed += letters;
  const request = replica.outgoing();
  const answer = (await post(edit.port, `${edit.base}.session/op`, { ...request, token: author.token })).json();
  assert.equal(answer.ok, true, 'the edit is confirmed');
  replica.answer(request, answer);
}

const typedText = (authors) => authors.reduce((text, a) => text.replace(a.after, a.after + a.typed), DECK);

async function crash(edit) {
  edit.child.kill('SIGKILL');
  await edit.exited;
}

function folderOf(t) {
  const { talk, config } = talkFolder(t);
  const start = () => startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  return { start, index: join(talk, 'index.html'), journal: join(talk, '.session', 'journal.jsonl') };
}

const letter = (n) => String.fromCharCode(97 + (n % 26));

test('every edit that was confirmed to two authors is in the text, on their pages, and in index.html after a kill', { timeout: 120_000 }, async (t) => {
  const { start, index } = folderOf(t);
  const authors = AUTHORS.map((a) => ({ ...a }));
  let typed = 0;
  for (const letters of [1, 5, 30]) {
    const edit = await start();
    for (const author of authors) await enter(edit, author);
    for (let i = 0; i < letters; i++) {
      for (const author of authors) await write(edit, author, letter(typed++));
    }
    await crash(edit);
    const again = await start();
    for (const author of authors) {
      const hello = await enter(again, author);
      assert.equal(hello.text, typedText(authors), `the text after ${letters} letters of each author and a kill`);
      assert.equal(author.replica.mine, typedText(authors), `the page of ${author.name}`);
    }
    await until(() => readFileSync(index, 'utf8') === typedText(authors), 'index.html to contain every confirmed edit');
    await crash(again);
  }
});

test('a journal that ends in a half-written entry is read up to the last whole entry, and later edits are kept as well', { timeout: 120_000 }, async (t) => {
  const { start, index, journal } = folderOf(t);
  await stopEdit(await start());
  const at = DECK.indexOf('First slide') + 'First slide'.length;
  const insert = (offset, text) => ({ applied: [['aclient', offset + 1]], patches: [{ start: at + offset, end: at + offset, text }] });
  const entries = [{ base: DECK, ...insert(0, ' one') }, insert(4, ' two'), insert(8, ' lost')].map((entry) => `\n${JSON.stringify(entry)}`);
  writeFileSync(journal, entries.join('').slice(0, -20));
  const ann = { ...AUTHORS[0], typed: ' one two' };

  let edit = await start();
  assert.equal((await enter(edit, { name: 'Cy' })).text, typedText([ann]));
  const ben = { ...AUTHORS[1] };
  await enter(edit, ben);
  await write(edit, ben, ' three');
  await crash(edit);

  edit = await start();
  assert.equal((await enter(edit, { name: 'Dee' })).text, typedText([ann, ben]));
  await until(() => readFileSync(index, 'utf8') === typedText([ann, ben]), 'index.html to contain the edits before and after the half-written entry');
});

test('a journal without a whole entry does not stop the start, and the edits after it are kept', { timeout: 120_000 }, async (t) => {
  const { start, journal } = folderOf(t);
  await stopEdit(await start());
  writeFileSync(journal, '\n{"base":"<!doctype html>\\n<html>');
  let edit = await start();
  const ann = { ...AUTHORS[0] };
  assert.equal((await enter(edit, ann)).text, DECK);
  await write(edit, ann, ' one');
  await crash(edit);
  edit = await start();
  assert.equal((await enter(edit, { name: 'Cy' })).text, typedText([ann]));
});

test('a change of index.html by another program between a kill and the next start is kept beside the confirmed edits', { timeout: 120_000 }, async (t) => {
  const { start, index } = folderOf(t);
  const authors = AUTHORS.map((a) => ({ ...a }));
  let edit = await start();
  for (const author of authors) await enter(edit, author);
  for (const word of [' one', ' two', ' three']) for (const author of authors) await write(edit, author, word);
  await crash(edit);
  const agent = (text) => text.replace('<h2>Two</h2>', '<h2>Changed by an agent</h2>');
  writeFileSync(index, agent(readFileSync(index, 'utf8')));
  edit = await start();
  await until(() => readFileSync(index, 'utf8') === agent(typedText(authors)), 'index.html to contain the change and the edits once');
  assert.equal((await enter(edit, { name: 'Cy' })).text, agent(typedText(authors)));
});

test('edits confirmed before and after a change of index.html by another program was taken are kept once after a kill', { timeout: 120_000 }, async (t) => {
  const { start, index } = folderOf(t);
  const ann = { ...AUTHORS[0] };
  let edit = await start();
  await enter(edit, ann);
  const added = `  <p>${'Added by an agent. '.repeat(20)}</p>\n`;
  const agent = (text) => text.replace('</section>\n</body>', `${added}</section>\n</body>`);
  writeFileSync(index, agent(DECK));
  let typed = 0;
  await until(async () => {
    await write(edit, ann, letter(typed++));
    return ann.replica.mine.includes(added);
  }, 'the change of the agent to be taken');
  await write(edit, ann, letter(typed++));
  await crash(edit);
  edit = await start();
  assert.equal((await enter(edit, { name: 'Cy' })).text, agent(typedText([ann])));
  await until(() => readFileSync(index, 'utf8') === agent(typedText([ann])), 'index.html to contain the change and the edits once');
});

test('the journal is removed once index.html contains its edits, and a text put back into index.html afterwards is taken', { timeout: 120_000 }, async (t) => {
  const { start, index, journal } = folderOf(t);
  const ann = { ...AUTHORS[0] };
  let edit = await start();
  await enter(edit, ann);
  await write(edit, ann, ' one');
  await until(() => !existsSync(journal), 'the journal to be removed');
  assert.equal(readFileSync(index, 'utf8'), typedText([ann]));
  await write(edit, ann, ' two');
  await crash(edit);

  edit = await start();
  await until(() => !existsSync(journal), 'the journal to be removed after the restart');
  assert.equal(readFileSync(index, 'utf8'), typedText([ann]));
  await stopEdit(edit);
  writeFileSync(index, DECK);
  edit = await start();
  assert.equal((await enter(edit, { name: 'Cy' })).text, DECK);
});

test('an edit whose answer was lost in the kill is not repeated by its page', { timeout: 120_000 }, async (t) => {
  const { start } = folderOf(t);
  const ann = { ...AUTHORS[0] };
  let edit = await start();
  await enter(edit, ann);
  const { replica } = ann;
  replica.edit(replica.mine.replace('First slide', 'First slide one'));
  ann.typed = ' one';
  await post(edit.port, `${edit.base}.session/op`, { ...replica.outgoing(), token: ann.token });
  await crash(edit);
  edit = await start();
  const hello = await enter(edit, ann);
  assert.equal(hello.text, typedText([ann]));
  assert.equal(replica.mine, typedText([ann]));
  assert.equal(replica.outgoing(), null);
});

test('a journal that cannot be removed still knows the last edit of each page', { skip: process.platform === 'win32' }, (t) => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'edit-journal-')));
  t.after(() => {
    chmodSync(folder, 0o755);
    rmSync(folder, { recursive: true, force: true });
  });
  const file = join(folder, 'journal.jsonl');
  const journal = new Journal(file, 'a', () => {});
  journal.record({ author: 'Anna', client: 'page-1', seq: 4, patches: [{ start: 1, end: 1, text: 'b' }] }, 'ab');
  chmodSync(folder, 0o555);
  journal.written('ab', 'ab');
  chmodSync(folder, 0o755);
  assert.equal(existsSync(file), true);
  journal.taken('abc', 'abc');
  const read = new Journal(file, 'abc', () => {}).read();
  assert.deepEqual([read.text, read.applied], ['abc', [['page-1', 4]]]);
});
