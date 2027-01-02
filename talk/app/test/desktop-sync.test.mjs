import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { personIdOf } from '../../src/edit/people.ts';
import { PersonKey } from '../../src/sync/seal.ts';
import { copied, devicesOf, heldWrite, pair, read, retitle, rowsOf, type, until } from './helpers/devices.mjs';
import { CHANGES, changing, wordsIn } from './helpers/large.mjs';
import { count, endDeleted, rows, syncServer } from './helpers/sync.mjs';

test('a talk that was on a device before the sign-in is on another device after its sign-in', async (t) => {
  const server = await syncServer(t);
  const { boot } = await devicesOf(t, server);
  const a = await boot('a', { signedIn: false });
  await a.create('Transfers');
  writeFileSync(a.file('Transfers', 'figures/plot.png'), Buffer.from([1, 2, 3]));
  await a.signIn();
  await a.settled();
  const b = await boot('b');
  await until(() => b.record('Transfers'), 'the talk to arrive');
  await b.settled();
  for (const path of ['index.html', 'preamble.tex', 'references.bib', 'figures/plot.png'])
    assert.equal(read(b.file('Transfers', path)), read(a.file('Transfers', path)), path);
  const [one, two] = [a, b].map((device) => device.record('Transfers'));
  for (const name of ['title', 'kind', 'themeVersion', 'createdAt']) assert.equal(two[name], one[name], name);
});

test('two devices with one talk open have the text of each other, and neither loses a word', async (t) => {
  const server = await syncServer(t);
  const { boot } = await devicesOf(t, server);
  const a = await boot('a');
  await a.create('Shared');
  await a.settled();
  const b = await boot('b');
  await until(() => b.record('Shared'), 'the talk to arrive');
  const [here, there] = await Promise.all([a.open('Shared'), b.open('Shared')]);
  for (let i = 0; i < 10; i++) {
    type(here, ` a${i}`, '</h1>');
    type(there, ` b${i}`, '</p>');
    if (i > 2) await until(() => there.authority.text.includes(` a${i - 3}`) && here.authority.text.includes(` b${i - 3}`), 'the words before');
  }
  const all = Array.from({ length: 10 }, (_, i) => [` a${i}`, ` b${i}`]).flat();
  const has = (session) => all.every((word) => session.authority.text.split(word).length === 2);
  await until(() => has(here) && has(there) && here.authority.text === there.authority.text, 'one text on both devices');
});

test('a closed talk gets what was written on the other device, and nothing is sent while nothing changes', async (t) => {
  const { server, a, b } = await pair(t);
  type(await a.open('Shared'), ' closed');
  await until(() => read(b.file('Shared', 'index.html')).includes(' closed'), 'the words to arrive');
  await until(() => b.pool.loadedCount() === 0, 'the talk to be closed');
  await a.shut('Shared');
  await Promise.all([a.settled(), b.settled()]);
  const before = rows(server, 'SELECT id, time FROM talks');
  for (let i = 0; i < 2; i++) await Promise.all([a.round(), b.round()]);
  assert.deepEqual(rows(server, 'SELECT id, time FROM talks'), before);
});

test('what was written without the server is on both devices once the server is back', async (t) => {
  const { server, a, b } = await pair(t);
  const [here, there] = await Promise.all([a.open('Shared'), b.open('Shared')]);
  type(here, ' first');
  await until(() => there.authority.text.includes(' first'), 'the talk to be followed');
  await server.stop();
  for (let i = 0; i < 5; i++) {
    type(here, ` a${i}`);
    type(there, ` b${i}`);
    if (!i) await until(() => a.logs.length && b.logs.length, 'both devices to miss the server');
  }
  await b.shut('Shared');
  await server.start();
  const words = Array.from({ length: 5 }, (_, i) => [` a${i}`, ` b${i}`]).flat();
  const has = (text) => words.every((word) => count(text, word) === 1);
  await until(() => has(here.authority.text) && has(read(b.file('Shared', 'index.html'))), 'the words of both');
});

test('a device that is killed again and again while two people write loses no word and writes none twice', async (t) => {
  const { a, b, boot, root } = await pair(t);
  const there = await b.open('Shared');
  const words = [];
  let device = a;
  for (let round = 0; round < 4; round++) {
    const here = await device.open('Shared');
    for (let i = 0; i < 6; i++) {
      type(here, ` a${round}.${i}`);
      type(there, ` b${round}.${i}`);
      words.push(` a${round}.${i}`, ` b${round}.${i}`);
      if (i > round) await until(() => there.authority.text.includes(` a${round}.${i - round - 1}`), 'the words before');
    }
    const copy = join(root, 'copy');
    copied(device.dataDir, copy);
    await device.close();
    rmSync(device.dataDir, { recursive: true });
    renameSync(copy, device.dataDir);
    device = await boot('a');
  }
  const here = await device.open('Shared');
  const has = ({ authority: { text } }) => words.every((word) => count(text, word) === 1);
  await until(() => has(here) && has(there), 'every word on both devices');
  assert.equal(here.authority.text, there.authority.text);
});

const add = (session, person, text) => {
  const start = session.authority.text.indexOf('<section');
  const slide = { start, end: session.authority.text.indexOf('>', start) + 1 };
  const made = session.comments.add(person, { text, base: session.authority.version, anchor: null, slide });
  assert.ok(made.id, JSON.stringify(made));
  return made;
};

test('comments and replies of both devices are in the talk on both, under one person', async (t) => {
  const { server, a, b } = await pair(t);
  const [here, there] = await Promise.all([a.open('Shared'), b.open('Shared')]);
  const [ann, bee] = [a, b].map((device) => personIdOf(device.person));
  const thread = add(here, ann, 'one');
  await until(() => there.comments.shared().comments.length === 1, 'the comment');
  assert.equal(there.comments.shared().comments[0].author, bee);
  await server.stop();
  assert.ok(here.comments.reply(thread.id, ann, { text: 'from a' }).id);
  assert.ok(there.comments.reply(thread.id, bee, { text: 'from b' }).id);
  add(there, bee, 'two');
  assert.ok(here.comments.resolve(thread.id, ann, true).id);
  await server.start();
  const wordsIn = (session) =>
    session.comments.shared().comments.map(({ text, resolved, replies }) => [text, !!resolved, replies.map((one) => one.text).sort()]);
  const wanted = [
    ['one', true, ['from a', 'from b']],
    ['two', false, []],
  ];
  await until(() => [here, there].every((session) => isDeepStrictEqual(wordsIn(session).sort(), wanted)), 'the comments of both');
  assert.ok(!JSON.stringify(there.comments.shared()).includes(ann));
});

test('replies of both devices are kept when one arrives while the other one is sent', async (t) => {
  const { a, b } = await pair(t);
  const [here, there] = await Promise.all([a.open('Shared'), b.open('Shared')]);
  const [ann, bee] = [a, b].map((device) => personIdOf(device.person));
  const { id } = add(here, ann, 'one');
  await until(() => there.comments.shared().comments.length === 1, 'the comment');
  const isHeld = heldWrite(t, b, 'Shared', 'comments');
  assert.ok(there.comments.reply(id, bee, { text: 'from b' }).id);
  await isHeld;
  assert.ok(here.comments.reply(id, ann, { text: 'from a' }).id);
  const repliesIn = ({ comments }) =>
    comments
      .shared()
      .comments[0].replies.map(({ text }) => text)
      .sort();
  await until(() => [here, there].every((session) => repliesIn(session).join() === 'from a,from b'), 'both replies on both devices');
});

test('the name of a talk is that of the last change, and a deleted and a restored talk are so on both devices', async (t) => {
  const { server, a, b } = await pair(t);
  const { id } = a.record('Shared');
  await a.ask(`/api/projects/${id}`, 'PATCH', { title: 'Renamed' });
  await until(() => b.record('Renamed'), 'the name');
  await b.ask(`/api/projects/${b.record('Renamed').id}`, 'PATCH', { title: 'Again' });
  await until(() => a.record('Again'), 'the second name');
  await a.ask(`/api/projects/${id}`, 'DELETE');
  await until(() => b.record('Again').deletedAt, 'the deletion');
  const [{ deleted }] = rows(server, 'SELECT deleted FROM talks');
  assert.deepEqual([a.record('Again').deletedAt, b.record('Again').deletedAt], [deleted, deleted]);
  await b.ask(`/api/projects/${b.record('Again').id}/restore`, 'POST');
  await until(() => a.record('Again').deletedAt === undefined, 'the talk to be restored');
  type(await a.open('Again'), ' restored');
  await until(() => read(b.file('Again', 'index.html')).includes(' restored'), 'the words of the restored talk');
});

test('a name that is given while the earlier name of the other device is read is the name on both devices', async (t) => {
  const { a, b } = await pair(t);
  const ids = [a, b].map((device) => device.record('Shared').id);
  const rename = (device, title) => device.ask(`/api/projects/${ids[device === a ? 0 : 1]}`, 'PATCH', { title });
  const names = () => [a, b].map((device) => device.records()[0].title);
  await b.open('Shared');
  const [reading, released] = [Promise.withResolvers(), Promise.withResolvers()];
  const { thread } = b.sync;
  const { call } = thread;
  t.mock.method(thread, 'call', async function (name, given) {
    const answer = await call.call(this, name, given);
    if (name === 'read' && given.name === 'project') {
      reading.resolve();
      await released.promise;
    }
    return answer;
  });
  await rename(a, 'Earlier');
  await reading.promise;
  await rename(b, 'Later');
  released.resolve();
  await b.round();
  assert.equal(names()[1], 'Later');
  await until(() => names().join() === 'Later,Later', 'the later name on both devices');
});

const DAY = 86_400_000;
const removedOn = async (device) => {
  device.store.changeRecord(device.records().at(-1).id, { deletedAt: Date.now() - 31 * DAY });
  await device.running.purgeDeleted();
};
const shownOn = (device) => device.records().filter(({ archived }) => !archived);

test('a talk is erased by the clock of the server, and a device whose clock is ahead removes only its own copy', async (t) => {
  const { server, a, b } = await pair(t);
  const { id } = a.record('Shared');
  await a.ask(`/api/projects/${id}`, 'DELETE');
  await until(() => b.record('Shared').deletedAt, 'the deletion');
  await removedOn(b);
  await Promise.all([a.round(), b.round()]);
  assert.equal(rows(server, 'SELECT id FROM talks').length, 1);
  assert.deepEqual([b.records().length, b.record('Shared').deletedAt], [1, undefined]);
  await a.ask(`/api/projects/${id}/restore`, 'POST');
  await until(() => shownOn(b).length === 1, 'the restored talk on the device that had removed it');
  await a.ask(`/api/projects/${id}`, 'DELETE');
  await until(() => !shownOn(b).length, 'the second deletion');
  endDeleted(server);
  for (const device of [a, b]) {
    await removedOn(device);
    await until(() => rowsOf(device, 'talk').length === 0, 'the talk to be forgotten');
  }
  assert.deepEqual([...a.logs, ...b.logs], []);
});

test('a talk that was deleted and removed without the server is deleted on the other device', async (t) => {
  const { server, a, b } = await pair(t);
  await a.signOut();
  await a.ask(`/api/projects/${a.record('Shared').id}`, 'DELETE');
  await removedOn(a);
  await a.signIn();
  await until(() => b.record('Shared').deletedAt, 'the deletion');
  assert.ok(Date.now() - rows(server, 'SELECT deleted FROM talks')[0].deleted < DAY);
  await a.round();
  assert.equal(a.records().length, 1);
});

test('a talk that is restored after the server erased it is sent again', async (t) => {
  const { server, a, b } = await pair(t);
  const { id } = a.record('Shared');
  await a.ask(`/api/projects/${id}`, 'DELETE');
  await until(() => b.record('Shared').deletedAt, 'the deletion');
  endDeleted(server);
  await a.ask(`/api/projects/${id}/restore`, 'POST');
  await until(() => shownOn(b).length === 1, 'the talk on the other device');
  assert.deepEqual([shownOn(a).length, rows(server, 'SELECT id FROM talks').length], [1, 1]);
});

test('a talk with edits that were not sent is kept after the other device deleted it and the server erased it, and one without edits is deleted', async (t) => {
  const { server, a, b } = await pair(t);
  await a.create('Second');
  await until(() => b.record('Second'), 'the second talk');
  await Promise.all([a.settled(), b.settled()]);
  await b.signOut();
  type(await b.open('Shared'), ' unsent');
  await b.shut('Shared');
  for (const { id } of a.records()) await a.ask(`/api/projects/${id}`, 'DELETE');
  await until(() => rows(server, 'SELECT id FROM talks WHERE deleted IS NOT NULL').length === 2, 'the deletions');
  endDeleted(server);
  await b.signIn();
  await until(() => shownOn(a).length === 1, 'the kept talk on the other device');
  assert.ok(read(join(a.device.dirOf(shownOn(a)[0].id), 'index.html')).includes(' unsent'));
  assert.deepEqual(
    shownOn(b).map(({ title }) => title),
    ['Shared'],
  );
  assert.ok(b.record('Second').deletedAt);
});

test('after a sign-out the talks stay and can be edited, and the edits are sent after the next sign-in', async (t) => {
  const { a, b } = await pair(t);
  await a.signOut();
  const session = await a.open('Shared');
  type(session, ' alone');
  await a.create('Later');
  await b.round();
  assert.ok(!read(b.file('Shared', 'index.html')).includes(' alone'));
  type(await b.open('Shared'), ' meanwhile', '</p>');
  await a.signIn();
  await until(() => b.record('Later'), 'the new talk');
  await until(() => read(b.file('Shared', 'index.html')).includes(' alone'), 'the edits of the time without an account');
  await until(() => session.authority.text.includes(' meanwhile'), 'the edits of the other device');
  assert.equal(b.records().length, 2);
});

test('a talk of one account is not sent to another account, and a talk of the other account arrives', async (t) => {
  const { server, a, boot, accountOf } = await pair(t);
  const other = await accountOf(await PersonKey.make(), 'bob');
  const c = await boot('c', { account: other });
  await c.create('Of Bob');
  await c.settled();
  await a.create('Open');
  await a.settled();
  const before = rows(server, 'SELECT id, n FROM talks WHERE owner <> ? ORDER BY id', other.id);
  await a.signOut();
  for (const title of ['Shared', 'Open']) type(await a.open(title), ' private');
  await a.shut('Shared');
  await a.signIn(other);
  await until(() => a.record('Of Bob'), 'the talk of the other account');
  await Promise.all([a.round(), c.round()]);
  assert.deepEqual(
    c.records().map(({ title }) => title),
    ['Of Bob'],
  );
  assert.deepEqual(rows(server, 'SELECT id, n FROM talks WHERE owner <> ? ORDER BY id', other.id), before);
  assert.equal(rows(server, 'SELECT id FROM talks').length, 3);
  assert.deepEqual(a.logs, []);
  for (const title of ['Shared', 'Open']) assert.ok((await a.open(title)).authority.text.includes(' private'), title);
});

test('a talk of another person, who shares it, does not arrive yet', async (t) => {
  const { server, a, boot, accountOf } = await pair(t);
  const [ann, bob] = [await accountOf(), await accountOf(await PersonKey.make(), 'bob')];
  const c = await boot('c', { account: bob });
  await c.create('Of Bob');
  await c.settled();
  const [{ id }] = await bob.talks();
  await (await bob.open(id)).share(ann.id, 'editor', ann.key.publicKey);
  assert.equal((await ann.talks()).length, 2);
  await a.round();
  assert.deepEqual(
    a.records().map(({ title }) => title),
    ['Shared'],
  );
  assert.deepEqual([a.sync.arriving, rows(server, 'SELECT id FROM talks').length], [false, 2]);
});

test('a device that ends while a change of the server enters a talk gets the change again', async (t) => {
  const { a, b, boot, root } = await pair(t);
  const here = await a.open('Shared');
  const there = await b.open('Shared');
  type(here, ' first');
  await until(() => there.authority.text.includes(' first'), 'the talk to be followed');
  const copy = join(root, 'copy');
  const { submit } = there.authority;
  t.mock.method(there.authority, 'submit', function (...given) {
    if (!existsSync(copy)) copied(b.dataDir, copy);
    return submit.apply(this, given);
  });
  type(here, ' second');
  await until(() => there.authority.text.includes(' second'), 'the change');
  await b.close();
  rmSync(b.dataDir, { recursive: true });
  renameSync(copy, b.dataDir);
  const again = await (await boot('b')).open('Shared');
  type(again, ' third');
  await until(() => here.authority.text.includes(' third') && again.authority.text.includes(' second'), 'the words of both devices');
  for (const { authority } of [here, again]) for (const word of [' first', ' second', ' third']) assert.equal(count(authority.text, word), 1, word);
});

test('a change of the server that the journal cannot take is not noted as received, and enters the talk later', async (t) => {
  const { a, b } = await pair(t);
  const here = await a.open('Shared');
  const there = await b.open('Shared');
  type(here, ' first');
  await until(() => there.authority.text.includes(' first'), 'the talk to be followed');
  await until(() => b.sync.live.values().next().value.ready, 'the first sync');
  const noted = () => rowsOf(b, 'change').length;
  const before = noted();
  b.journals.run("CREATE TRIGGER full BEFORE INSERT ON steps BEGIN SELECT RAISE(ABORT, 'no space is left'); END");
  type(here, ' second');
  await until(() => b.logs.some((line) => line.includes('no space is left')), 'the journal to fail');
  await until(() => b.logs.some((line) => line.includes('could not be synced')), 'the sync to fail');
  assert.deepEqual([noted(), there.authority.text.includes(' second')], [before, false]);
  b.journals.run('DROP TRIGGER full');
  await until(() => there.authority.text.includes(' second'), 'the change after there is space again');
  for (const { authority } of [here, there]) for (const word of [' first', ' second']) assert.equal(count(authority.text, word), 1, word);
});

test('after an older copy of the server is put back, each word and each file is in the talk or kept beside it', async (t) => {
  const { server, a, b } = await pair(t);
  const copy = await server.copy();
  type(await a.open('Shared'), ' newer');
  writeFileSync(a.file('Shared', 'figures/newer.png'), Buffer.from([1, 2, 3]));
  await until(() => read(b.file('Shared', 'index.html')).includes(' newer'), 'the words');
  await until(() => existsSync(b.file('Shared', 'figures/newer.png')), 'the file');
  await a.shut('Shared');
  await Promise.all([a.settled(), b.settled()]);
  await server.putBack(copy);
  type(await b.open('Shared'), ' newest');
  await b.shut('Shared');
  const textOf = (device) => read(device.file('Shared', 'index.html'));
  const isIn = (device, word) => textOf(device).includes(word) || device.asides('Shared').some(({ mine }) => mine.includes(word));
  await until(() => a.asides('Shared').length && b.asides('Shared').length, 'the kept texts');
  await Promise.all([a.round(), b.round()]);
  await until(() => textOf(a) === textOf(b), 'one text on both devices');
  assert.deepEqual([isIn(a, ' newer'), isIn(b, ' newer'), isIn(b, ' newest')], [true, true, true]);
  await until(() => rows(server, 'SELECT id FROM parts').length === rowsOf(a, 'parts')[0].value.length, 'the file on the server');
  for (const device of [a, b]) assert.deepEqual([...readFileSync(device.file('Shared', 'figures/newer.png'))], [1, 2, 3]);
});

test('many edits of a device without the server lose no word, neither when the device is killed nor when the other one changed the same words', async (t) => {
  const { a, b, boot, root } = await pair(t);
  await b.signOut();
  const [here, there] = [await a.open('Shared'), await b.open('Shared')];
  const words = { a: [], b: [] };
  const write = (session, name, i) => (type(session, ` ${name}${i}.`, i % 2 ? '</h1>' : '</p>'), words[name].push(` ${name}${i}.`));
  retitle(here, 'One title');
  retitle(there, 'Another title');
  for (let i = 0; i < 40; i++) write(here, 'a', i);
  for (let i = 0; i < 600; i++) write(there, 'b', i);
  await until(() => a.sync.live.values().next().value.ready, 'the first sync');
  const copy = join(root, 'copy');
  copied(b.dataDir, copy);
  await b.close();
  rmSync(b.dataDir, { recursive: true });
  renameSync(copy, b.dataDir);
  const again = await boot('b', { signedIn: false });
  assert.ok(rowsOf(again, 'edit').length < 256);
  const open = await again.open('Shared');
  await again.signIn();
  await until(() => words.a.every((word) => count(open.authority.text, word) === 1), 'the words of the first device');
  await until(() => !again.synced.unsent().length && !a.synced.unsent().length && here.authority.text === open.authority.text, 'one text on both devices');
  const [aside, ...others] = again.asides('Shared');
  assert.deepEqual([others, a.asides('Shared')], [[], []]);
  assert.ok(aside.mine.includes('Another title') && open.authority.text.includes('One title'));
  for (const word of words.b) assert.ok(count(open.authority.text, word) === 1 || count(aside.mine, word) === 1, word);
});

test('a talk that arrives in several pages is the same after a restart, and nothing of it is sent again', async (t) => {
  const { server, a, b, boot } = await pair(t);
  const inTalk = (column) => rows(server, `SELECT ${column} AS value FROM talks`)[0].value;
  const there = await b.open('Shared');
  await b.signOut();
  const here = await a.open('Shared');
  for (let i = 0; i < 12; i++) {
    const before = inTalk('n');
    type(here, ` ${String.fromCharCode(97 + i).repeat(500_000)}`, '</p>');
    await until(() => inTalk('n') > before, 'the pasted text on the server');
  }
  assert.ok(inTalk('upto') > 0);
  await b.signIn();
  await until(() => there.authority.text === here.authority.text, 'the pasted text on the other device');
  const sent = inTalk('n');
  await b.close();
  const again = await boot('b');
  const open = await again.open('Shared');
  await until(() => again.sync.live.values().next().value?.ready, 'the first sync');
  assert.equal(inTalk('n'), sent);
  assert.ok(open.authority.text === here.authority.text);
});

test('a text that could not be written beside the talk after a conflict is kept at the next start', async (t) => {
  const { a, b, boot } = await pair(t, 'Shared', { offline: 60_000, offlineMost: 60_000, most: 60_000 });
  await b.signOut();
  retitle(await a.open('Shared'), 'One title');
  await until(() => !a.synced.unsent().length, 'the title on the server');
  const there = await b.open('Shared');
  retitle(there, 'Another title');
  const { dir } = b.synced;
  chmodSync(dir, 0o500);
  try {
    await b.signIn();
    await until(() => b.logs.some((line) => line.includes('EACCES')), 'the write to fail');
  } finally {
    chmodSync(dir, 0o700);
  }
  type(there, ' later', '</p>');
  await b.sync.thread.call('send', { project: b.record('Shared').id }).catch(() => {});
  await b.close();
  const again = await boot('b');
  await until(() => again.asides('Shared').length, 'the kept text');
  const [{ mine }] = again.asides('Shared');
  assert.ok(mine.includes('Another title'));
  await until(() => read(again.file('Shared', 'index.html')).includes(' later'), 'the later words');
});

test('the home page is told when the talks begin to arrive and when all are there', async (t) => {
  const server = await syncServer(t);
  const { boot } = await devicesOf(t, server);
  const [a, b] = [await boot('a'), await boot('b', { signedIn: false })];
  await b.signIn();
  const told = [];
  b.sync.options.onNews = () => told.push(b.sync.arriving);
  await until(() => !b.sync.arriving, 'the first round');
  assert.deepEqual(told.splice(0), [false]);
  await a.create('Later');
  await until(() => b.record('Later') && !b.sync.arriving, 'the talk to arrive');
  assert.deepEqual([told[0], told.at(-1)], [true, false]);
});

test('talks arrive in the order of their last edit, and arriving ends once all are there', async (t) => {
  const server = await syncServer(t);
  const { boot } = await devicesOf(t, server);
  const a = await boot('a', { signedIn: false });
  const titles = ['One', 'Two', 'Three', 'Four'];
  for (const title of titles) await a.create(title);
  await a.signIn();
  await a.settled();
  for (const title of ['Three', 'One', 'Four', 'Two']) {
    type(await a.open(title), ' edited');
    await a.shut(title);
    await a.round();
    await a.settled();
  }
  const b = await boot('b');
  const seen = [];
  assert.equal(b.sync.arriving, true);
  await until(() => {
    for (const { title } of b.records()) if (!seen.includes(title)) seen.push(title);
    return seen.length === 4;
  }, 'all talks');
  assert.deepEqual(seen, ['Two', 'Four', 'One', 'Three']);
  await until(() => !b.sync.arriving, 'the end of the arrival');
  assert.equal(b.news, 4);
});

test('at the sign-in the talks of the other device arrive before the newer talks of this device are sent', async (t) => {
  const server = await syncServer(t);
  const { boot } = await devicesOf(t, server);
  const a = await boot('a');
  for (const title of ['One', 'Two']) await a.create(title);
  await a.settled();
  const b = await boot('b', { signedIn: false });
  for (const title of ['Three', 'Four', 'Five']) await b.create(title);
  await b.signIn();
  const sent = [];
  const { arrive } = b.sync;
  b.sync.arrive = async (info) => {
    sent.push(rows(server, 'SELECT id FROM talks').length - 2);
    await arrive.call(b.sync, info);
  };
  await b.settled();
  assert.deepEqual(b.records().map(({ title }) => title).sort(), ['Five', 'Four', 'One', 'Three', 'Two']);
  assert.deepEqual(sent, [0, 0]);
});

test('a device that only receives edits leaves the time of the last edit as it is', async (t) => {
  const { server, a, b } = await pair(t);
  await a.create('Second');
  await until(() => b.record('Second'), 'the second talk');
  await Promise.all([a.settled(), b.settled()]);
  await b.signOut();
  for (const title of ['Second', 'Shared']) {
    type(await a.open(title), ' edited');
    await a.shut(title);
    await a.round();
    await a.settled();
  }
  const times = () => rows(server, 'SELECT id, time FROM talks ORDER BY time');
  const before = times();
  await b.signIn();
  await until(() => ['Second', 'Shared'].every((title) => read(b.file(title, 'index.html')).includes(' edited')), 'the edits');
  await b.settled();
  await Promise.all([a.round(), b.round()]);
  assert.deepEqual(times(), before);
});

test('an edit of a talk that is closed at once is sent at once', async (t) => {
  const { a, b } = await pair(t, 'Shared', { opened: 60_000, walk: 3_600_000 });
  type(await a.open('Shared'), ' quick');
  await a.shut('Shared');
  await until(() => read(b.file('Shared', 'index.html')).includes(' quick'), 'the edit');
});

test('a server that lost a talk gets it again from both devices, as one talk', async (t) => {
  const server = await syncServer(t);
  const { boot } = await devicesOf(t, server);
  const [a, b] = [await boot('a'), await boot('b')];
  const empty = await server.copy();
  await a.create('Shared');
  await until(() => b.record('Shared'), 'the talk to arrive');
  await Promise.all([a.settled(), b.settled()]);
  await server.putBack(empty);
  await until(() => rows(server, 'SELECT id FROM talks').length === 1, 'the talk on the server');
  type(await a.open('Shared'), ' kept');
  await until(() => read(b.file('Shared', 'index.html')).includes(' kept'), 'the words');
  assert.deepEqual([a.records().length, b.records().length], [1, 1]);
});

test('300 changes that arrive at once enter an open talk as one operation, and typing goes on meanwhile', async (t) => {
  const { a, b, accountOf } = await pair(t);
  const there = await b.open('Shared');
  type(there, ' open');
  await until(() => read(a.file('Shared', 'index.html')).includes(' open'), 'the talk to be followed');
  await b.signOut();
  const change = await changing(await accountOf());
  const all = await change(CHANGES);
  const { n } = there.authority;
  await b.signIn();
  let typed = 0;
  await until(() => {
    if (wordsIn(there.authority.text) === all) return true;
    type(there, ` t${typed++}`);
    return false;
  }, 'the changes');
  assert.ok(typed > 0);
  assert.equal(there.authority.n - n - typed, 1);
});
