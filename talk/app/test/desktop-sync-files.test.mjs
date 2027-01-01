import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { swapped } from '../../desktop/swapped.ts';
import { devicesOf, heldWrite, pair, read, type, until } from './helpers/devices.mjs';
import { syncServer } from './helpers/sync.mjs';

test('files are added, changed, and deleted on the other device, open or not', async (t) => {
  const { a, b } = await pair(t);
  await b.open('Shared');
  const [plot, notes] = ['figures/plot.svg', 'data/orbits/notes.txt'];
  mkdirSync(a.file('Shared', 'data/orbits'), { recursive: true });
  writeFileSync(a.file('Shared', plot), '<svg/>');
  writeFileSync(a.file('Shared', notes), 'one');
  const there = (path) => existsSync(b.file('Shared', path)) && read(b.file('Shared', path));
  await until(() => there(plot) === '<svg/>' && there(notes) === 'one', 'the new files');
  writeFileSync(b.file('Shared', plot), '<svg width="2"/>');
  await until(() => read(a.file('Shared', plot)) === '<svg width="2"/>', 'the changed file');
  rmSync(a.file('Shared', notes));
  await until(() => there(notes) === false, 'the file to be deleted');
  assert.equal(read(a.file('Shared', plot)), '<svg width="2"/>');
});

test('a file that was changed on both devices is kept in both versions, and a change is kept over a deletion', async (t) => {
  const { server, a, b } = await pair(t);
  for (const name of ['both.csv', 'gone.csv', 'equal.csv']) writeFileSync(a.file('Shared', `data/${name}`), 'first');
  await until(() => existsSync(b.file('Shared', 'data/gone.csv')) && existsSync(b.file('Shared', 'data/equal.csv')), 'the files');
  await until(() => existsSync(b.file('Shared', 'data/both.csv')), 'the files');
  await Promise.all([a.settled(), b.settled()]);
  await server.stop();
  writeFileSync(a.file('Shared', 'data/both.csv'), 'of a');
  writeFileSync(b.file('Shared', 'data/both.csv'), 'of b!');
  rmSync(a.file('Shared', 'data/gone.csv'));
  writeFileSync(b.file('Shared', 'data/gone.csv'), 'changed');
  for (const device of [a, b]) writeFileSync(device.file('Shared', 'data/equal.csv'), 'the same');
  await server.start();
  const list = (device) =>
    readdirSync(device.file('Shared', 'data'))
      .filter((name) => name !== '.gitkeep')
      .sort();
  const names = ['both-2.csv', 'both.csv', 'equal.csv', 'gone.csv'];
  await until(() => [a, b].every((device) => isDeepStrictEqual(list(device), names)), 'both versions');
  for (const device of [a, b])
    assert.deepEqual(['both-2.csv', 'both.csv'].map((name) => read(device.file('Shared', `data/${name}`))).sort(), ['of a', 'of b!']);
  for (const name of names) assert.equal(read(a.file('Shared', `data/${name}`)), read(b.file('Shared', `data/${name}`)), name);
  assert.equal(read(a.file('Shared', 'data/gone.csv')), 'changed');
});

test('a file of one device is kept when it arrives while the same file of the other device is sent', async (t) => {
  const { a, b } = await pair(t);
  await b.open('Shared');
  await until(() => b.sync.parts.size && b.sync.live.values().next().value?.ready, 'the first sync');
  const isHeld = heldWrite(t, b, 'Shared', 'files/data/both.csv');
  writeFileSync(b.file('Shared', 'data/both.csv'), 'of b!');
  await isHeld;
  writeFileSync(a.file('Shared', 'data/both.csv'), 'of a');
  const names = ['both-2.csv', 'both.csv'];
  const files = (device) => names.map((name) => existsSync(device.file('Shared', `data/${name}`)) && read(device.file('Shared', `data/${name}`)));
  await until(() => [a, b].every((device) => isDeepStrictEqual(files(device), ['of b!', 'of a'])), 'both versions on both devices');
});

test('a file above the limit of the first pass arrives after the talk', async (t) => {
  const server = await syncServer(t);
  const { boot } = await devicesOf(t, server);
  const a = await boot('a', { signedIn: false });
  await a.create('Movie');
  const movie = randomBytes(5 * 1024 * 1024);
  mkdirSync(a.file('Movie', 'media'), { recursive: true });
  writeFileSync(a.file('Movie', 'media/movie.mp4'), movie);
  await a.signIn();
  await a.settled();
  const b = await boot('b');
  await until(() => b.record('Movie'), 'the talk');
  await b.settled();
  assert.deepEqual(readFileSync(b.file('Movie', 'media/movie.mp4')), movie);
});

test('a file that is changed right after it arrived is sent', async (t) => {
  const { a, b } = await pair(t);
  const names = Array.from({ length: 25 }, (_, i) => `data/${i}.csv`);
  for (const name of names) writeFileSync(a.file('Shared', name), 'first');
  const changed = new Set();
  await until(() => {
    for (const name of names) {
      if (changed.has(name) || !existsSync(b.file('Shared', name))) continue;
      changed.add(name);
      writeFileSync(b.file('Shared', name), 'second');
    }
    return changed.size === names.length;
  }, 'the files');
  await until(() => names.every((name) => read(a.file('Shared', name)) === 'second'), 'the changes');
});

test('what was changed in the folder of a closed talk is on the other device', async (t) => {
  const { a, b } = await pair(t);
  const deck = a.file('Shared', 'index.html');
  writeFileSync(deck, read(deck).replace('</h1>', ' outside</h1>'));
  writeFileSync(a.file('Shared', 'preamble.tex'), '\\newcommand{\\mu}{x}\n');
  await until(() => read(b.file('Shared', 'index.html')).includes(' outside'), 'the change of the deck');
  await until(() => read(b.file('Shared', 'preamble.tex')).includes('newcommand'), 'the preamble');
  await until(() => read(b.file('Shared', 'tex.js')).includes('mu'), 'the macros');
});

test('the versions and the people of a talk are on the other device', async (t) => {
  const { a, b } = await pair(t);
  const session = await a.open('Shared');
  type(session, ' first');
  await session.saved();
  await a.shut('Shared');
  await a.settled();
  const c = a.file('Shared', '.session/history.jsonl');
  assert.ok(existsSync(c), readdirSync(a.file('Shared', '.session')).join());
  assert.ok(existsSync(b.file('Shared', '.session/history.jsonl')));
});

test('a name is replaced in a file that is read in pieces, also across the end of a piece', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tycho-swapped-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [from, to] = [join(dir, 'from'), join(dir, 'to')];
  for (const words of ['', 'was!', '-was!-was!was!wa-s!', `${'a'.repeat(1000)}was!wa`]) {
    writeFileSync(from, words);
    for (let size = 4; size < 24; size++) {
      await swapped(from, to, ['was!', 'now!'], size);
      assert.equal(read(to), words.replaceAll('was!', 'now!'), `${size}`);
    }
  }
});
