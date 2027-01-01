import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs, { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http, { request } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { BOX_MAX } from '../../src/sync/protocol.ts';
import { randomBytes, SEAL_BYTES, TalkKey, toBase64Url } from '../../src/sync/seal.ts';
import { PIECE_BYTES, SyncAccount } from '../../src/sync/talk.ts';
import { runBackup } from '../ops/backup.mjs';
import { loadConfig } from '../server/config.ts';
import { startAppServer } from '../server/http.ts';
import { bytes, code, connection, count, DECK, filesIn, REPO_ROOT, rows, settle, syncServer, textOf, together } from './helpers/sync.mjs';

const DAY = 24 * 60 * 60 * 1000;
const ADMIN = { adminExternalIds: ['github:1000'] };
const KEPT = 1_000_000_000;
const FREE = 5_000_000_000;

const figure = (length) => {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 65_536) crypto.getRandomValues(out.subarray(i, i + 65_536));
  return out;
};
const sealed = (length) => new Uint8Array(length).fill(1, 0, 1);
const filesOf = (server) => filesIn(join(server.dir, 'files')).length;
const countedIn = (server) =>
  rows(
    server,
    `SELECT (SELECT 256 * count(*) FROM talks)
      + (SELECT total(256 + length(key)) FROM shares)
      + (SELECT total(256 + length(box)) FROM changes)
      + (SELECT total(256 + length(head)) FROM parts)
      + (SELECT total(256 + (size + 4095) / 4096 * 4096) FROM pieces) AS bytes`,
  )[0].bytes;

async function admin(t, options) {
  const server = await syncServer(t, ADMIN, options);
  return { server, ann: await server.person('ann') };
}

function backUp(server) {
  const bin = join(server.root, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'restic'), '#!/bin/sh\n', { mode: 0o755 });
  const { errors } = runBackup({ dataDir: join(server.root, 'data'), resticRepo: 'none', env: { PATH: `${bin}${delimiter}${process.env.PATH}` } });
  assert.deepEqual(errors, []);
}

test('a talk that does not fit is refused as storage-full, stays on the device, and is synced after the limit was raised', async (t) => {
  const { server, ann } = await admin(t);
  const ben = await server.person('ben');
  const talk = await ben.create(DECK);
  const { used } = await ben.account();
  assert.ok(used >= DECK.length);
  await assert.rejects(ben.setLimit(ben.id, 1), code(403, 'forbidden'));
  await ann.setLimit(ben.id, used + 1000);

  const image = figure(65_536);
  await assert.rejects(talk.write('files/figure.png', image), code(507, 'storage-full'));
  await assert.rejects(ben.create(DECK.repeat(4)), code(507, 'storage-full'));
  talk.edit(talk.text.replace('Words of slide 0', 'long '.repeat(1000)));
  await assert.rejects(talk.sync(), code(507, 'storage-full'));
  assert.ok(talk.text.includes('long long'));
  assert.equal(talk.unsent, true);
  assert.equal((await ben.account()).used, used);
  assert.equal(filesOf(server), 1);

  await ann.setLimit(ben.id, KEPT);
  await settle(talk);
  await talk.write('files/figure.png', image);
  const second = await ben.open(talk.id);
  assert.ok(second.text.includes('long long'));
  assert.deepEqual(await second.read('files/figure.png'), image);
  assert.ok((await ben.account()).used > used + 65_536);
  await talk.write('files/figure.png', null);
  assert.ok((await ben.account()).used < 65_536);
});

test('each talk, person, part, piece, and change is counted, and nothing is stored with a limit of 0', async (t) => {
  const { server, ann } = await admin(t);
  const ben = await server.person('ben');
  const [talk, other] = await together(ann, ben);
  talk.foldAfter = 3;
  for (let i = 0; i < 8; i++) {
    talk.edit(talk.text.replace('.</p>', ` w${i}.</p>`));
    await talk.sync();
    await talk.write('comments', figure(5000 * (8 - i)));
    await other.sync();
    await other.write(`files/${i}`, i % 3 ? figure(i) : null);
    assert.equal((await ann.account()).used, countedIn(server));
  }
  await talk.write('comments', null);
  await talk.share(ben.id, 'viewer', ben.key.publicKey);
  await talk.unshare(ben.id);
  const { used } = await ann.account();
  assert.equal(used, countedIn(server));

  await ann.setLimit(ann.id, 0);
  await assert.rejects(ann.create(DECK), code(507, 'storage-full'));
  const head = { 'x-head': 'AQAA' };
  await assert.rejects(ann.request('PUT', `talks/${talk.id}/parts/${'B'.repeat(22)}?was=`, undefined, head), code(507, 'storage-full'));
  await assert.rejects(ann.request('POST', `talks/${talk.id}/changes?client=${'C'.repeat(22)}&seq=1&base=${talk.version}`), code(507, 'storage-full'));
  await assert.rejects(talk.share(ben.id, 'editor', ben.key.publicKey), code(507, 'storage-full'));
  assert.equal((await ann.account()).used, used);
  assert.equal(used, countedIn(server));
});

test('an erased talk leaves only its identifier on the server, and is not sent again', async (t) => {
  const { server, ann } = await admin(t);
  const ben = await server.person('ben');
  const kept = await ann.create(DECK);
  const { used } = await ann.account();
  const files = filesOf(server);
  const [talk, seen] = await together(ann, ben);
  await talk.write('files/figure.png', figure(BOX_MAX + 10));
  talk.edit(talk.text.replace('Words of slide 0', 'Words of a deleted talk'));
  await talk.sync();
  await seen.receive();
  await seen.write('files/notes.png', figure(BOX_MAX + 10));
  await talk.receive();
  assert.equal((await ben.account()).used, 0);
  assert.equal((await ann.account()).used, countedIn(server));
  await assert.rejects(ben.erase(talk.id), code(403, 'forbidden'));

  const waiting = assert.rejects(talk.receive(30_000), code(410, 'erased'));
  await ann.erase(talk.id);
  await waiting;
  await ann.erase(talk.id);
  assert.equal((await ann.account()).used, used);
  assert.equal(used, countedIn(server));
  assert.deepEqual(
    (await ann.talks()).map(({ id }) => id),
    [kept.id],
  );
  assert.deepEqual(await ben.talks(), []);
  await assert.rejects(seen.receive(), code(404, 'not-found'));
  await assert.rejects(ann.create(DECK, talk.key), code(410, 'erased'));
  await assert.rejects(ben.create(DECK, talk.key), code(409, 'taken'));
  for (const table of ['changes', 'parts', 'shares', 'runs', 'pieces'])
    assert.equal(rows(server, `SELECT count(*) AS n FROM ${table} WHERE talk = ?`, talk.id)[0].n, 0, table);
  server.purge();
  server.purge();
  assert.equal(filesOf(server), files);
});

test('an erased talk leaves no file of an editor who sent it while the server had no copy of the talk', async (t) => {
  const { server, ann } = await admin(t);
  const ben = await server.person('ben');
  const copy = await server.copy();
  const files = filesOf(server);
  const [talk, seen] = await together(ann, ben);
  await server.putBack(copy);
  await assert.rejects(seen.write('files/notes.png', figure(BOX_MAX + 10)), code(404, 'not-found'));
  await ann.create(DECK, talk.key);
  assert.ok((await ben.account()).used > BOX_MAX);
  await ann.erase(talk.id);
  for (const person of [ann, ben]) assert.equal((await person.account()).used, 0);
  assert.deepEqual(rows(server, 'SELECT * FROM pieces'), []);
  server.purge();
  server.purge();
  assert.equal(filesOf(server), files);
});

test('a deleted talk is erased 30 days after its deletion by the clock of the server, unless it was restored', async (t) => {
  const { server, ann } = await admin(t);
  const ben = await server.person('ben');
  const [talk] = await together(ann, ben);
  const { time } = (await ann.talks())[0];
  const deletedAt = async () => {
    for (const [person, login] of [
      [ann, 'ann'],
      [ben, 'ben'],
    ])
      person.session = await SyncAccount.signIn(server.url, server.github.token(login));
    const [[own], [seen]] = [await ann.talks(), await ben.talks()];
    assert.deepEqual(seen?.deletedAt, own?.deletedAt);
    return own?.deletedAt;
  };
  const begin = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now: begin });
  const at = async (days) => {
    t.mock.timers.setTime(begin + days * DAY);
    server.purge();
    return deletedAt();
  };
  await assert.rejects(ben.setDeleted(talk.id, true), code(403, 'forbidden'));
  assert.equal(await deletedAt(), null);
  assert.equal(await ann.setDeleted(talk.id, true), begin);
  assert.equal(await at(20), begin);
  assert.equal(await ann.setDeleted(talk.id, true), begin);
  assert.equal(await ann.setDeleted(talk.id, false), null);
  assert.equal(await at(40), null);
  assert.equal(await ann.setDeleted(talk.id, true), begin + 40 * DAY);
  assert.equal((await ann.talks())[0].time, time);
  assert.equal(await at(69.9), begin + 40 * DAY);
  const waiting = assert.rejects(talk.receive(30_000), code(410, 'erased'));
  assert.equal(await at(70), undefined);
  await waiting;
  await assert.rejects(ann.setDeleted(talk.id, false), code(410, 'erased'));
  assert.equal((await ann.account()).used, 0);
  for (const table of ['changes', 'parts', 'shares', 'runs', 'pieces', 'talks'])
    assert.equal(rows(server, `SELECT count(*) AS n FROM ${table}`)[0].n, 0, table);
});

test('no new data is taken while less than 5 GB of the disk are free, and reading and deleting still work', async (t) => {
  let free = FREE;
  const { server, ann } = await admin(t, { freeBytes: () => free });
  const ben = await server.person('ben');
  const link = connection();
  const [talk] = await together(await server.person('cy', link), ben);
  await talk.write('comments', bytes('a comment'));
  talk.edit(talk.text.replace('Words of slide 0', 'Words without an answer'));
  link.lost = /./;
  await assert.rejects(talk.send());
  link.lost = null;

  free = FREE - 1;
  await talk.sync();
  const files = filesOf(server);
  await assert.rejects(ann.create(DECK), code(507, 'storage-full'));
  await assert.rejects(talk.write('comments', bytes('b')), code(507, 'storage-full'));
  talk.edit(talk.text.replace('Words of slide 1', 'Words on a full disk'));
  await assert.rejects(talk.sync(), code(507, 'storage-full'));
  assert.equal(filesOf(server), files);

  const opened = await ben.open(talk.id);
  assert.ok(opened.text.includes('Words without an answer'));
  assert.equal(textOf(await opened.read('comments')), 'a comment');
  await opened.write('comments', null);
  await talk.unshare(ben.id);
  free = FREE;
  await settle(talk);
  assert.equal(talk.unsent, false);
});

test('the free space of the disk is read from the system', async (t) => {
  const { statfsSync } = fs;
  t.after(() => {
    fs.statfsSync = statfsSync;
    syncBuiltinESMExports();
  });
  const { ann } = await admin(t);
  await ann.create(DECK);
  fs.statfsSync = (path) => ({ ...statfsSync(path), bavail: Math.floor(FREE / 4096), bsize: 4096 });
  syncBuiltinESMExports();
  await assert.rejects(ann.create(DECK), code(507, 'storage-full'));
});

test('a request above 4 MiB is refused before its body is read', async (t) => {
  const { server, ann } = await admin(t);
  const talk = await ann.create(DECK);
  const used = countedIn(server);
  const change = `talks/${talk.id}/changes?client=${'C'.repeat(22)}&seq=1&base=${talk.version}`;
  const piece = `talks/${talk.id}/pieces/${'B'.repeat(22)}?file=${'F'.repeat(22)}&i=0`;
  for (const [method, path] of [
    ['POST', change],
    ['PUT', piece],
  ]) {
    await assert.rejects(ann.request(method, path, sealed(BOX_MAX + 1)), code(413, 'too-large'));
    await assert.rejects(ann.request(method, path, new Uint8Array(20 * BOX_MAX)), code(413, 'too-large'));
  }
  assert.equal(filesOf(server), 1);
  assert.equal(countedIn(server), used);
  await ann.request('PUT', piece, new Uint8Array(BOX_MAX));
  await ann.request('POST', change, sealed(BOX_MAX));
  assert.equal((await ann.account()).used, countedIn(server));
});

test('a talk with large changes is given in several answers, and is folded after 4 MiB of changes', async (t) => {
  const { server, ann } = await admin(t);
  const talk = await ann.create(DECK);
  const follower = await ann.open(talk.id);
  const { version } = talk;
  for (let i = 0; i < 7; i++)
    await ann.request('POST', `talks/${talk.id}/changes?client=${toBase64Url(randomBytes(12))}&seq=1&base=${version}`, sealed(BOX_MAX));
  const feed = async (query) => ann.request('GET', `talks/${talk.id}/changes?${query}`).then((answer) => answer.arrayBuffer());
  for (const query of [`past=${version}`, 'whole=0']) assert.ok((await feed(query)).byteLength < 1.4 * BOX_MAX);
  const opened = await ann.open(talk.id);
  assert.equal(opened.text, DECK);
  await follower.receive();
  assert.equal(follower.version, opened.version);

  opened.edit(DECK.replace('Words of slide 0', 'Words after them'));
  await opened.sync();
  const [{ upto, n }] = rows(server, 'SELECT upto, n FROM talks');
  assert.equal(upto, n - 1);
  opened.edit(DECK.replace('Words of slide 0', 'Words later'));
  await opened.sync();
  assert.equal(rows(server, 'SELECT upto FROM talks')[0].upto, upto);
  await settle(opened, follower, talk);
  assert.equal(talk.text, opened.text);
  assert.equal(follower.text, opened.text);
});

test('an edit larger than one change is sent in several changes', async (t) => {
  const { server, ann } = await admin(t);
  const talk = await ann.create(DECK);
  const film = '\u0001😀"語'.repeat(400_000);
  talk.edit(talk.text.replace('Words of slide 0', film));
  await settle(talk);
  const { text } = await ann.open(talk.id);
  assert.equal(text === DECK.replace('Words of slide 0', film), true);
  assert.ok(rows(server, 'SELECT max(seq) AS seq FROM changes')[0].seq > 1);
});

test('a file is stored in pieces, and its upload goes on after the last stored piece when the connection broke', async (t) => {
  const { server, ann } = await admin(t);
  const link = connection();
  let cut = 0;
  const breaking = async (url, init) => {
    if (init.method === 'PUT' && url.includes('&i=') && ++cut === 3) {
      const half = init.body.subarray(0, init.body.length / 2);
      const broken = new ReadableStream({
        start: (to) => to.enqueue(half),
        pull: async (to) => {
          while (filesOf(server) < 4) await new Promise((done) => setTimeout(done, 5));
          to.error(new Error('the connection broke'));
        },
      });
      return fetch(url, { ...init, body: broken, duplex: 'half', headers: { ...init.headers, 'content-length': String(init.body.length) } });
    }
    return link.fetch(url, init);
  };
  const ben = await server.person('ben', { fetch: breaking });
  const talk = await ben.create(DECK);
  const film = figure(4 * (BOX_MAX - SEAL_BYTES) + 1);
  cut = 0;
  await assert.rejects(talk.write('files/film.mp4', film), TypeError);
  assert.deepEqual(rows(server, 'SELECT count(*) AS n FROM pieces')[0].n, 3);
  link.asked.length = 0;
  await talk.write('files/film.mp4', film);
  assert.deepEqual(
    link.asked.map((one) => one.split('/')[0]),
    ['GET pieces', 'PUT pieces', 'PUT pieces', 'PUT pieces', 'PUT parts'],
  );
  const { used } = await ben.account();
  assert.equal(used, countedIn(server));
  assert.ok(Buffer.from(await (await ben.open(talk.id)).read('files/film.mp4')).equals(film));
  assert.ok(Math.max(...filesIn(join(server.dir, 'files')).map(({ bytes: { length } }) => length)) <= BOX_MAX);
  assert.equal(filesOf(server), 6);
  await ann.setLimit(ben.id, used + 1000);
  await talk.write('files/film.mp4', film.subarray(1));
  await assert.rejects(talk.write('files/another.mp4', film), code(507, 'storage-full'));
});

test('an upload that was not finished is removed after a day, and is not counted any more', async (t) => {
  const { server, ann } = await admin(t);
  const talk = await ann.create(DECK);
  const { used } = await ann.account();
  await ann.request('PUT', `talks/${talk.id}/pieces/${'B'.repeat(22)}?file=${'F'.repeat(22)}&i=0`, new Uint8Array(100));
  assert.ok((await ann.account()).used > used);
  server.purge();
  server.purge();
  assert.equal(filesOf(server), 2);
  rows(server, 'UPDATE pieces SET time = time - ?', DAY + 1000);
  for (let i = 0; i < 2; i++) server.purge();
  assert.equal(filesOf(server), 1);
  assert.equal((await ann.account()).used, used);
  assert.equal((await ann.open(talk.id)).text, DECK);
});

test('a talk, a part, and a deletion that are sent again after a lost answer succeed', async (t) => {
  const { server } = await admin(t);
  const link = connection();
  const ann = await server.person('cy', link);
  const twice = async (work, lost) => {
    link.lost = lost;
    for (let i = 0; i < 2; i++) await assert.rejects(work(), TypeError);
    link.lost = null;
    return work();
  };
  const key = await TalkKey.make();
  const talk = await twice(() => ann.create(DECK, key), /deck=/);
  assert.equal(talk.text, DECK);
  assert.equal((await ann.talks()).length, 1);
  await assert.rejects(ann.create(`${DECK} `, key), code(409, 'taken'));

  await talk.write('comments', bytes('first'));
  await twice(() => talk.write('comments', bytes('second')), /parts/);
  assert.equal(textOf(await talk.read('comments')), 'second');
  await twice(() => talk.write('comments', null), /parts/);
  assert.equal(await talk.read('comments'), null);
});

test('the second of two devices that write one part is refused as changed, and writes it after it received the first', async (t) => {
  const { server, ann } = await admin(t);
  const [first, second] = await together(ann, await server.person('ben'));
  await first.write('comments', bytes('of Ann'));
  await assert.rejects(second.write('comments', bytes('of Ben')), code(409, 'changed'));
  await second.sync();
  assert.equal(textOf(await second.read('comments')), 'of Ann');
  await second.write('comments', bytes('of Ann and Ben'));
  await assert.rejects(first.write('comments', null), code(409, 'changed'));
  await first.sync();
  assert.equal(textOf(await first.read('comments')), 'of Ann and Ben');
});

test('a file that was replaced is kept while the last copy of the database names it, and is then removed', async (t) => {
  const { server, ann } = await admin(t);
  const talk = await ann.create(DECK);
  await talk.write('comments', bytes('in the backup'));
  backUp(server);
  for (let i = 0; i < 3; i++) await talk.write('comments', bytes(`comment ${i}`));
  for (let i = 0; i < 5; i++) server.purge();
  assert.equal(filesOf(server), 3);
  backUp(server);
  server.purge();
  server.purge();
  assert.equal(filesOf(server), 2);
  await talk.write('comments', bytes('after the backup'));
  writeFileSync(join(server.dir, 'backup.sqlite'), 'not a database');
  for (let i = 0; i < 3; i++) server.purge();
  assert.equal(filesOf(server), 3);
  await server.stop();
  await server.start();
  assert.equal((await ann.open(talk.id)).text, DECK);
});

test('a server starts from the backup, and the newer edits and files are sent again', async (t) => {
  const { server, ann } = await admin(t);
  const [first, second] = await together(ann, await server.person('ben'));
  first.edit(first.text.replace('Words of slide 0', 'Words before the backup'));
  await settle(first, second);
  await first.write('comments', bytes('in the backup'));
  backUp(server);
  await first.write('comments', bytes('after the backup'));
  second.edit(second.text.replace('Words of slide 1', 'Words after the backup'));
  await settle(first, second);
  await server.stop();
  const copy = readFileSync(join(server.dir, 'backup.sqlite'));
  for (const name of ['sync.sqlite', 'sync.sqlite-wal', 'sync.sqlite-shm']) rmSync(join(server.dir, name), { force: true });
  writeFileSync(join(server.dir, 'sync.sqlite'), copy);
  await server.start();
  const opened = await ann.open(first.id);
  assert.equal(opened.text, DECK.replace('Words of slide 0', 'Words before the backup'));
  assert.equal(textOf(await opened.read('comments')), 'in the backup');
  await settle(first, second, opened);
  for (const words of ['Words before the backup', 'Words after the backup'])
    for (const talk of [first, second, opened]) assert.equal(count(talk.text, words), 1);
  assert.equal((await ann.account()).used, countedIn(server));
});

test('each answer about a write waits until the database is on the disk, except the answer about a change', { timeout: 60_000 }, async (t) => {
  const { fsync } = fs;
  t.after(() => {
    fs.fsync = fsync;
    syncBuiltinESMExports();
  });
  const { server, ann } = await admin(t);
  const talk = await ann.create(DECK);
  const waiting = [];
  fs.fsync = (file, done) => waiting.push([fs.fstatSync(file).ino, () => fsync(file, done)]);
  syncBuiltinESMExports();
  const journal = fs.statSync(join(server.dir, 'sync.sqlite-wal')).ino;
  let done = false;
  const written = talk.write('comments', null).then(() => (done = true));
  while (!waiting.length && !done) await new Promise((next) => setTimeout(next, 5));
  assert.equal(rows(server, 'SELECT count(*) AS n FROM parts')[0].n, 2);
  await ann.account();
  assert.equal(done, false);
  assert.equal(waiting[0][0], journal);
  waiting.shift()[1]();
  await written;

  talk.edit(talk.text.replace('Words of slide 0', 'Words'));
  assert.equal(await talk.send(), true);
  while (!waiting.length) await new Promise((next) => setTimeout(next, 5));
  assert.equal(waiting[0][0], journal);
  fs.fsync = fsync;
  syncBuiltinESMExports();
  waiting.shift()[1]();
});

test('a server is closed once, also when it is asked to close again after another server was started', async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'tycho-talk-closed-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const config = loadConfig({}, { host: '127.0.0.1', port: 0, dataDir, repoRoot: REPO_ROOT, devAuth: true, secureCookies: false });
  const closed = await startAppServer(config, { log: () => {} });
  await Promise.all([closed.close(), closed.close()]);
  const { ann } = await admin(t);
  await closed.close();
  const talk = await ann.create(DECK);
  assert.equal((await ann.open(talk.id)).text, DECK);
});

const idOf = () => toBase64Url(randomBytes(16));

async function atTheLimit(t) {
  const { server, ann } = await admin(t);
  const [owner, editor] = [await server.person('ben'), await server.person('cy')];
  const [talk, other] = await together(owner, editor);
  await talk.write('files/film.mp4', figure(5 * 1024 * 1024));
  await other.sync();
  const { used } = await owner.account();
  await ann.setLimit(owner.id, used + 10_000);
  return { server, owner, editor, talk, other, used };
}

test('a larger file in place of another is refused before its first piece, and the text is still synced', async (t) => {
  const { server, owner, talk, other, used } = await atTheLimit(t);
  await assert.rejects(talk.write('files/film.mp4', figure(12 * 1024 * 1024)), code(507, 'storage-full'));
  assert.equal((await owner.account()).used, used);
  talk.edit(talk.text.replace('Words of slide 0', 'Words after it'));
  await settle(talk, other);
  await talk.write('files/film.mp4', figure(5 * 1024 * 1024));
  assert.equal((await owner.account()).used, countedIn(server));
});

test('pieces with new names are counted, also when the file that they would replace is larger than each of them', async (t) => {
  const { owner, editor, talk, used } = await atTheLimit(t);
  const id = await talk.key.partId('files/film.mp4');
  const send = () => editor.request('PUT', `talks/${talk.id}/pieces/${id}?file=${idOf()}&i=0`, new Uint8Array(BOX_MAX));
  await send();
  for (let i = 0; i < 3; i++) await assert.rejects(send(), code(507, 'storage-full'));
  assert.ok((await owner.account()).used < used + 1.01 * BOX_MAX);
});

test('a piece is not added to a file that a part of the talk names', async (t) => {
  const { server, ann } = await admin(t);
  const [talk, other] = await together(ann, await server.person('ben'));
  await talk.write('comments', bytes('a comment'));
  const files = rows(server, 'SELECT id, file FROM parts');
  assert.equal(files.length, 2);
  for (const { id } of files)
    for (const { file } of files) {
      const upto = id === files[0].id ? '' : `&upto=${talk.version}`;
      for (const query of ['', upto])
        await assert.rejects(ann.request('PUT', `talks/${talk.id}/pieces/${id}?file=${file}&i=1${query}`, new Uint8Array(100)), (e) => e.status === 409);
    }
  await other.sync();
  assert.equal((await ann.open(talk.id)).text, DECK);
  assert.equal(textOf(await other.read('comments')), 'a comment');
});

test('the pieces of a text that was refused as a whole are not counted any more', async (t) => {
  const { server, ann } = await admin(t);
  const [first, second] = await together(ann, await server.person('ben'));
  first.edit(first.text.replace('Words of slide 0', 'Words of Ann'));
  await first.send();
  await first.receive();
  second.edit(second.text.replace('Words of slide 1', 'Words of Ben'));
  const id = await first.key.partId('index.html');
  const query = `file=${idOf()}&upto=${first.version}`;
  await ann.request('PUT', `talks/${first.id}/pieces/${id}?${query}&i=0`, new Uint8Array(BOX_MAX));
  await second.send();
  assert.equal(rows(server, 'SELECT * FROM pieces').length, 2);
  const { version } = first.parts.get('index.html');
  await assert.rejects(ann.request('PUT', `talks/${first.id}/parts/${id}?was=${version}&${query}`, undefined, { 'x-head': 'AQ' }), code(409, 'changed'));
  assert.equal(rows(server, 'SELECT * FROM pieces').length, 1);
  assert.equal((await ann.account()).used, countedIn(server));
  await settle(first, second);
  assert.equal(first.text, DECK.replace('Words of slide 0', 'Words of Ann').replace('Words of slide 1', 'Words of Ben'));
});

test('the server goes on after old files could not be removed, and the reason is in its log', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const said = [];
  const { server, ann } = await admin(t, { log: (message) => said.push(message) });
  const talk = await ann.create(DECK);
  const files = join(server.dir, 'files');
  fs.renameSync(files, `${files}-away`);
  t.mock.timers.tick(60 * 60 * 1000);
  fs.renameSync(`${files}-away`, files);
  assert.equal(said.filter((message) => /old data.*ENOENT/.test(message)).length, 1);
  assert.equal((await ann.open(talk.id)).text, DECK);
});

test('a file that is written during the first look for unused files is kept', async (t) => {
  const { server, ann } = await admin(t);
  const talk = await ann.create(DECK);
  const { fetch } = ann;
  ann.fetch = async (url, init) => {
    if (init.method !== 'PUT' || !url.includes('&i=')) return fetch(url, init);
    const body = new ReadableStream({
      start: (to) => to.enqueue(init.body.subarray(0, 10)),
      pull: async (to) => {
        while (filesOf(server) < 2) await new Promise((done) => setTimeout(done, 5));
        server.purge();
        to.enqueue(init.body.subarray(10));
        to.close();
      },
    });
    return fetch(url, { ...init, body, duplex: 'half', headers: { ...init.headers, 'content-length': String(init.body.length) } });
  };
  await talk.write('comments', bytes('written during the purge'));
  ann.fetch = fetch;
  for (let i = 0; i < 2; i++) server.purge();
  assert.equal(textOf(await talk.read('comments')), 'written during the purge');
});

test('a piece on a slow connection is taken for as long as some of it arrives every two minutes', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { server, ann } = await admin(t);
  const talk = await ann.create(DECK);
  const size = 20_000;
  const slow = async (file, pauses) => {
    const upload = request(`${server.url}/api/sync/talks/${talk.id}/pieces/${'B'.repeat(22)}?file=${file.repeat(22)}&i=0`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${ann.session}`, 'content-length': size },
    });
    const answered = once(upload, 'response');
    const arrived = () => Math.max(0, ...filesIn(join(server.dir, 'files')).map(({ bytes: { length } }) => length % size));
    const send = async (i) => {
      upload.write(new Uint8Array(1000));
      while (arrived() < 1000 * i) await new Promise((done) => setTimeout(done, 5));
    };
    await send(1);
    for (const [i, pause] of pauses.entries()) {
      await send(i + 2);
      t.mock.timers.tick(pause);
    }
    upload.end(new Uint8Array(size - 1000 * (pauses.length + 1)));
    return (await answered)[0].statusCode;
  };
  assert.equal(await slow('F', Array(14).fill(120_000)), 200);
  await assert.rejects(slow('G', [120_000, 240_000]), /ECONNRESET|EPIPE|hang up/);
});

test('a piece of which some is still arriving after 30 minutes is refused', { timeout: 60_000 }, async (t) => {
  const { createServer } = http;
  const make = (by) => {
    http.createServer = by;
    syncBuiltinESMExports();
  };
  t.after(() => make(createServer));
  make((listener) => createServer({ connectionsCheckingInterval: 20 }, listener));
  let app;
  const { server, ann } = await admin(t, { start: async (...options) => (app = await startAppServer(...options)) });
  assert.equal(app.server.requestTimeout, 30 * 60_000);
  const talk = await ann.create(DECK);
  app.server.requestTimeout = 200;
  const upload = request(`${server.url}/api/sync/talks/${talk.id}/pieces/${'B'.repeat(22)}?file=${'F'.repeat(22)}&i=0`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${ann.session}`, 'content-length': 1_000_000 },
  });
  const sending = setInterval(() => upload.write(new Uint8Array(1)), 10);
  t.after(() => clearInterval(sending));
  upload.on('error', () => {});
  const ended = await once(upload, 'response').then(
    ([{ statusCode }]) => statusCode,
    (e) => e.code,
  );
  assert.ok([408, 'ECONNRESET', 'EPIPE'].includes(ended), `${ended}`);
});

test('a large file is read and written piece by piece, and a broken download goes on after its last piece', async (t) => {
  const { ann } = await admin(t);
  const sizes = [];
  let broken = 0;
  const { fetch } = ann;
  ann.fetch = async (url, init) => {
    const answer = await fetch(url, init);
    if (!/\/(pieces|parts)\//.test(url)) return answer;
    if (init.method === 'GET' && url.includes('/parts/') && ++broken === 3) throw new TypeError('the connection broke');
    const body = await answer.arrayBuffer();
    sizes.push(init.body?.length ?? 0, body.byteLength);
    return new Response(body, answer);
  };
  const talk = await ann.create(DECK);
  const film = figure(4 * PIECE_BYTES + 1);
  const steps = [];
  const read = async (start, end) => {
    steps.push('read');
    return film.slice(start, end);
  };
  broken = 0;
  await talk.write('files/film.mp4', { size: film.length, read });
  assert.equal(steps.length, 10);
  assert.ok(Math.max(...sizes) <= BOX_MAX);

  const pieces = [];
  const take = async (piece) => {
    await new Promise(setImmediate);
    assert.equal(broken, pieces.length + (pieces.length < 2 ? 1 : 2));
    pieces.push(piece);
  };
  broken = 0;
  await assert.rejects(talk.readPieces('files/film.mp4', take), /the connection broke/);
  assert.equal(pieces.length, 2);
  await talk.readPieces('files/film.mp4', take, pieces.length);
  assert.equal(pieces.length, 5);
  assert.ok(Buffer.concat(pieces).equals(film));
  assert.ok(Math.max(...sizes) <= BOX_MAX);

  const same = await (await ann.open(talk.id)).read('files/film.mp4');
  assert.ok(Buffer.from(same).equals(film));
  await assert.rejects(talk.readPieces('files/other.mp4', take), code(404, 'not-found'));
});

test('a file that is replaced during its download is told apart from a broken connection', async (t) => {
  const { ann } = await admin(t);
  const talk = await ann.create(DECK);
  const other = await ann.open(talk.id);
  const [older, newer] = [figure(2 * PIECE_BYTES), figure(2 * PIECE_BYTES)];
  await talk.write('files/film.mp4', older);
  await other.sync();
  const replace = async () => {
    await other.write('files/film.mp4', newer);
  };
  await assert.rejects(talk.readPieces('files/film.mp4', replace), code(409, 'changed'));
  await talk.sync();
  const pieces = [];
  await talk.readPieces('files/film.mp4', async (piece) => pieces.push(piece));
  assert.ok(Buffer.concat(pieces).equals(newer));

  const { fetch } = ann;
  let asked = 0;
  ann.fetch = async (url, init) => {
    if (url.includes('/parts/') && init.method === 'GET' && ++asked === 2) await other.write('files/film.mp4', older);
    return fetch(url, init);
  };
  assert.ok(Buffer.from(await talk.read('files/film.mp4')).equals(older));
});

for (const how of ['once', 'after its connection broke', 'by two devices at the same time']) {
  test(`a text of 5 MiB is sent again after an older copy was put back, ${how}, and the words of others are received`, async (t) => {
    const { server, ann } = await admin(t);
    const [first, second] = await together(ann, await server.person('ben'));
    const third = await ann.open(first.id);
    const older = await server.copy();
    const large = Array.from({ length: 5 * 1024 }, (_, i) => `    <p>${i} ${toBase64Url(randomBytes(780))}</p>\n`).join('');
    assert.ok(large.length > 5 * 1024 * 1024);
    first.edit(first.text.replace('</section>', `${large}</section>`));
    const twice = how.startsWith('by two');
    await settle(...(twice ? [first, third] : [first]));
    await server.putBack(older);
    second.edit(second.text.replace('Words of slide 3', 'Words of Ben'));
    await second.sync();
    if (how.startsWith('after')) {
      const { fetch } = ann;
      let sent = 0;
      ann.fetch = async (url, init) => {
        const answer = await fetch(url, init);
        if (init.method === 'PUT' && ++sent === 1) throw new TypeError('fetch failed');
        return answer;
      };
      await assert.rejects(first.sync(), /fetch failed/);
    }
    second.edit(second.text.replace('Words of slide 4', 'Later words of Ben'));
    await Promise.all([first.sync(), second.sync(), ...(twice ? [third.sync()] : [])]);
    await settle(first, second, third);
    const text = DECK.replace('</section>', `${large}</section>`).replace('Words of slide 3', 'Words of Ben').replace('Words of slide 4', 'Later words of Ben');
    for (const talk of [first, second, third, await ann.open(first.id)])
      assert.ok(talk.text === text, `${talk.text.length} letters in place of ${text.length}`);
  });
}
