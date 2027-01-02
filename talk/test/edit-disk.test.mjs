import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs, { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Authority, Disk, start } from '../theme/edit.mjs';
import { appendOwnFile, openOwnSync, readOwnFile } from '../src/edit/disk.ts';
import { DECK, post, startEdit, stopEdit, talkFolder, until } from './helpers/session.mjs';

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function setup(t, text, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'slides disk-'));
  const file = join(dir, 'index.html');
  writeFileSync(file, text);
  const authority = new Authority(text, { epoch: 'E' });
  const lines = [];
  const disk = new Disk(file, authority, false, { log: (m) => lines.push(m), ...options });
  t.after(async () => {
    await disk.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dir, file, authority, disk, lines };
}

const big = (mb) => DECK.replace('</body>', `<!-- ${'x'.repeat(mb * 1024 * 1024)} -->\n</body>`);

const temporary = (dir) => readdirSync(dir).filter((n) => n.endsWith('.tmp'));

async function inFlight(dir, timeout = 20_000) {
  const started = performance.now();
  while (temporary(dir).length === 0) {
    if (performance.now() - started > timeout) throw new Error('timed out waiting for a write in flight');
    await new Promise((done) => setImmediate(done));
  }
}

function insert(authority, what, text, author = 'Ann') {
  const at = authority.text.indexOf(what);
  assert.ok(at >= 0, `${what} is not in the text`);
  return authority.enter([{ start: at, end: at, text }], author);
}

test('a file of the session is neither read nor appended to through a linked parent folder on macOS', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'slides nofollow-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'real'));
  writeFileSync(join(dir, 'real', 'history.jsonl'), 'a\n');
  symlinkSync(join(dir, 'real'), join(dir, 'linked'), 'junction');
  appendOwnFile(join(dir, 'real', 'history.jsonl'), 'b\n');
  assert.equal(readOwnFile(join(dir, 'real', 'history.jsonl')), 'a\nb\n');
  const linked = join(dir, 'linked', 'history.jsonl');
  if (process.platform === 'darwin') {
    assert.throws(() => readOwnFile(linked), { code: 'ELOOP' });
    assert.throws(() => appendOwnFile(linked, 'c\n'), { code: 'ELOOP' });
  } else assert.equal(readOwnFile(linked), 'a\nb\n');
});

test('a file of the session is neither read nor appended to through a link without O_NOFOLLOW, as on Windows', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'slides nofollow-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'outside.json'), 'secret\n');
  symlinkSync(join(dir, 'outside.json'), join(dir, 'linked.json'));
  const append = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT;
  assert.throws(() => openOwnSync(join(dir, 'linked.json'), fs.constants.O_RDONLY, 0), { code: 'ELOOP' });
  assert.throws(() => openOwnSync(join(dir, 'linked.json'), append, 0), { code: 'ELOOP' });
  assert.equal(readFileSync(join(dir, 'outside.json'), 'utf8'), 'secret\n');
  const fd = openOwnSync(join(dir, 'new.jsonl'), append, 0);
  writeSync(fd, 'a\n');
  closeSync(fd);
  closeSync(openOwnSync(join(dir, 'new.jsonl'), append, 0));
  assert.equal(readFileSync(join(dir, 'new.jsonl'), 'utf8'), 'a\n');
});

test('without O_NOFOLLOW, a file swapped for a link after it was examined is refused, and a file replaced by another file is opened', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'slides swap-')));
  const lstat = fs.lstatSync;
  t.after(() => {
    fs.lstatSync = lstat;
    syncBuiltinESMExports();
    rmSync(dir, { recursive: true, force: true });
  });
  const file = join(dir, 'people.json');
  const afterLstat = (swap) => {
    let swapped = false;
    fs.lstatSync = (...args) => {
      const stats = lstat(...args);
      if (!swapped && args[0] === file) {
        swapped = true;
        swap();
      }
      return stats;
    };
    syncBuiltinESMExports();
  };
  writeFileSync(join(dir, 'outside.json'), 'secret\n');
  writeFileSync(file, 'old\n');
  afterLstat(() => {
    rmSync(file);
    symlinkSync(join(dir, 'outside.json'), file);
  });
  assert.throws(() => openOwnSync(file, fs.constants.O_RDONLY, 0), { code: 'ELOOP' });
  rmSync(file);
  writeFileSync(file, 'old\n');
  afterLstat(() => {
    writeFileSync(join(dir, 'next.json'), 'new\n');
    renameSync(join(dir, 'next.json'), file);
  });
  const fd = openOwnSync(file, fs.constants.O_RDONLY, 0);
  try {
    assert.equal(readFileSync(fd, 'utf8'), 'new\n');
  } finally {
    closeSync(fd);
  }
  assert.equal(readFileSync(join(dir, 'outside.json'), 'utf8'), 'secret\n');
});

test('a stop while a write is in flight writes the newest text, and the older write does not land after it', { timeout: 60_000 }, async (t) => {
  const { dir, file, authority, disk } = setup(t, big(20));
  insert(authority, '<h2>One', 'ONE ');
  await inFlight(dir);
  insert(authority, '<h2>Two', 'TWO ');
  await disk.stop();
  await disk.idle();
  const after = readFileSync(file, 'utf8');
  assert.ok(after.includes('ONE <h2>One'), 'the file lacks the operation written first');
  assert.ok(after.includes('TWO <h2>Two'), 'the file lacks the operation entered just before the stop');
  assert.deepEqual(temporary(dir), []);
});

test('a write of index.html syncs the temporary file before the rename, and the folder after it where the system allows', { timeout: 60_000 }, async (t) => {
  const { open } = fsp, { renameSync: rename } = fs;
  const events = [];
  t.after(() => {
    [fsp.open, fs.renameSync] = [open, rename];
    syncBuiltinESMExports();
  });
  fsp.open = async (path, ...rest) => {
    const handle = await open(path, ...rest), sync = handle.sync.bind(handle);
    handle.sync = () => (events.push(`sync ${String(path).endsWith('.tmp') ? 'tmp' : 'folder'}`), sync());
    return handle;
  };
  fs.renameSync = (from, to) => (events.push('rename'), rename(from, to));
  syncBuiltinESMExports();
  const { file, authority } = setup(t, DECK, { quiet: 5, latest: 20 });
  insert(authority, '<h2>One', 'ONE ');
  await until(() => readFileSync(file, 'utf8').includes('ONE ') && events.length >= (process.platform === 'win32' ? 2 : 3), 'the write', 5000);
  assert.deepEqual(events, process.platform === 'win32' ? ['sync tmp', 'rename'] : ['sync tmp', 'rename', 'sync folder']);
});

test('a stop right after another program wrote the file keeps the change of this program and the last operation', { timeout: 60_000 }, async (t) => {
  const { file, authority, disk } = setup(t, DECK);
  insert(authority, '<h2>One', 'ONE ');
  writeFileSync(file, DECK.replace('<h2>Two', 'AGENT <h2>Two'));
  await disk.stop();
  const after = readFileSync(file, 'utf8');
  assert.ok(after.includes('ONE <h2>One'), 'the file lacks the operation entered before the stop');
  assert.ok(after.includes('AGENT <h2>Two'), 'the file lacks the change of the other program');
  assert.equal(authority.text, after);
});

test('a change of the file by another program while the edit command writes it is merged, and not overwritten', { timeout: 60_000 }, async (t) => {
  const deck = big(20);
  const { dir, file, authority } = setup(t, deck);
  insert(authority, '<h2>One', 'ONE ');
  await inFlight(dir);
  writeFileSync(file, deck.replace('<h2>Two', 'AGENT <h2>Two'));
  await until(() => {
    const now = readFileSync(file, 'utf8');
    return now === authority.text && now.includes('AGENT <h2>Two') && now.includes('ONE <h2>One');
  }, 'the file and the authority to hold the operation and the change of the other program', 15_000);
});

test('a file written in two steps is taken once it is complete, and an empty file is not taken before 5 s', { timeout: 60_000 }, async (t) => {
  const { file, authority, disk, lines } = setup(t, DECK);
  disk.start();
  const edited = DECK.replace('<h2>One', 'EDITED <h2>One');
  writeFileSync(file, edited.slice(0, Math.floor(edited.length * 0.3)));
  await until(() => authority.text !== DECK || lines.some((l) => l.includes('partly written')), 'the disk to see the first step');
  writeFileSync(file, edited);
  await until(() => authority.text.includes('EDITED') && readFileSync(file, 'utf8') === authority.text, 'the second step to be merged');
  assert.equal(authority.text, edited);

  const emptied = performance.now();
  writeFileSync(file, '');
  await until(() => authority.text === '', 'the empty file to be taken', 15_000);
  const after = performance.now() - emptied;
  assert.ok(after >= 5000, `the empty file was taken ${Math.round(after)} ms after it was written`);
});

async function saveInTwoSteps(file, text, cut, pause) {
  const fd = openSync(file, 'w');
  try {
    writeSync(fd, text.slice(0, cut));
    await pause();
    writeSync(fd, text.slice(cut));
  } finally {
    closeSync(fd);
  }
}

function savedDemo() {
  const deck = readFileSync('test-deck-3d.html', 'utf8'), edited = deck.replace('<h2', 'EDITED <h2');
  return { deck, edited, second: edited.indexOf('<h2', edited.indexOf('<h2') + 1) };
}

function assertWhole(file, authority, expected) {
  assert.equal(authority.text.length, expected.length, 'the session does not hold the whole text');
  assert.ok(authority.text === expected, 'the session differs from the whole text');
  assert.ok(readFileSync(file, 'utf8') === expected, 'the file differs from the whole text');
}

test('a save of the demo deck that pauses after 30 percent until this part is taken ends with the whole text, and with the edit that a person made in the pause', { timeout: 60_000 }, async (t) => {
  const { deck, edited, second } = savedDemo();
  const cut = Math.floor(edited.length * 0.3), part = edited.slice(0, cut);
  {
    const { file, authority, disk } = setup(t, deck);
    disk.start();
    await saveInTwoSteps(file, edited, cut, () => until(() => authority.text === part, 'the first part to be taken', 15_000));
    await disk.stop();
    assertWhole(file, authority, edited);
  }
  {
    const { file, authority, disk } = setup(t, deck);
    disk.start();
    writeFileSync(file, part);
    await until(() => authority.text === part, 'the first part to be taken', 15_000);
    authority.enter([{ start: second, end: second, text: 'ANN ' }], 'Ann');
    await until(() => readFileSync(file, 'utf8') === authority.text, 'the write of the edit of the person');
    writeFileSync(file, edited);
    await disk.stop();
    assertWhole(file, authority, `${edited.slice(0, second)}ANN ${edited.slice(second)}`);
  }
});

test('an agent that writes back after more than 100 writes of people keeps every edit of the people', { timeout: 120_000 }, async (t) => {
  const deck = readFileSync('test-deck.html', 'utf8');
  assert.ok(deck.includes('<body>\n') && deck.includes('</body>'), 'the test deck lacks a body');
  const { file, authority, disk } = setup(t, deck, { quiet: 5, latest: 20, poll: 20 });
  disk.start();
  const read = authority.text;
  const tokens = [];
  for (let k = 0; k < 120; k++) {
    const headings = [...authority.text.matchAll(/<h2/g)].map((m) => m.index);
    assert.ok(headings.length >= 5, 'the test deck has fewer than five headings');
    const at = headings[k % headings.length];
    tokens.push(`P${k}Q `);
    authority.enter([{ start: at, end: at, text: tokens[k] }], 'Ann');
    await until(() => readFileSync(file, 'utf8').includes(tokens[k]), `the write of ${tokens[k]}`);
  }
  writeFileSync(file, read.replace('<body>\n', '<body>\n<p>AGENT FIRST</p>\n').replace('</body>', '<p>AGENT LAST</p>\n</body>'));
  await until(() => {
    const now = readFileSync(file, 'utf8');
    return now === authority.text && now.includes('AGENT FIRST') && now.includes('AGENT LAST');
  }, 'the change of the agent to be merged');
  const after = readFileSync(file, 'utf8');
  assert.deepEqual(tokens.filter((token) => !after.includes(token)), []);
});

const timesIn = (text, part) => text.split(part).length - 1;

async function typeInto(authority, file, at, word) {
  insert(authority, at, word);
  const text = authority.text;
  await until(() => readFileSync(file, 'utf8') === text, `the write of ${word.trim()}`);
}

test('an agent that changes a line in which a person typed before and after its read keeps every word once', { timeout: 120_000 }, async (t) => {
  for (const before of [8, 10, 20]) {
    const { file, authority, disk } = setup(t, DECK, { quiet: 5, latest: 20, poll: 20 });
    disk.start();
    const words = Array.from({ length: before + 3 }, (_, k) => ` w${k}`);
    for (const word of words.slice(0, before)) await typeInto(authority, file, ' slide</p>', word);
    const read = readFileSync(file, 'utf8');
    for (const word of words.slice(before)) await typeInto(authority, file, ' slide</p>', word);
    writeFileSync(file, read.replace('First', 'FIRST'));
    await until(() => readFileSync(file, 'utf8') === authority.text && authority.text.includes('FIRST'), 'the change of the agent to be merged');
    assert.ok(authority.text.includes(`<p style="left: 10px">FIRST${words.join('')} slide</p>`), `${before} words before the read: ${authority.text.split('\n')[5]}`);
  }
});

function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let r = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 2 ** 32;
  };
}

test('an outside write back to an earlier text keeps the newer edits of the session, and says so in a line of the log', { timeout: 60_000 }, async (t) => {
  const { file, authority, disk, lines } = setup(t, DECK, { quiet: 5, latest: 20, poll: 20 });
  disk.start();
  insert(authority, 'Second slide', 'Very ');
  await until(() => readFileSync(file, 'utf8') === authority.text, 'the edit of the person to be written');
  writeFileSync(file, DECK);
  await until(() => lines.some((l) => l.includes('earlier text')), 'a line of the log on the earlier text');
  await until(() => readFileSync(file, 'utf8') === authority.text, 'the session text to be written back');
  assert.ok(authority.text.includes('Very Second slide'), 'the session lost its newer edit');
});

test('a file with the conflict markers of git is not taken nor written over, the host is told, a flush reports the edit unwritten, and the file is taken once the markers are gone', { timeout: 60_000 }, async (t) => {
  const errors = [];
  const { file, authority, disk, lines } = setup(t, DECK, { quiet: 5, latest: 20, poll: 20, onWriteError: (e) => errors.push(e) });
  disk.start();
  insert(authority, 'Second slide', 'Very ');
  await until(() => readFileSync(file, 'utf8') === authority.text, 'the edit of the person to be written');
  const good = authority.text;
  const conflicted = good.replace('  <h2>One</h2>\n', '<<<<<<< HEAD\n  <h2>One</h2>\n=======\n  <h2>Uno</h2>\n>>>>>>> origin/main\n');
  writeFileSync(file, conflicted);
  await until(() => errors.some((e) => e?.message.includes('conflict markers')), 'the host to be told of the markers');
  insert(authority, 'First slide', 'Typed ');
  assert.equal(await disk.flush(), false, 'a flush reported an unwritten edit as written');
  await sleep(300);
  assert.equal(readFileSync(file, 'utf8'), conflicted, 'the file with the markers was written over');
  assert.ok(!authority.text.includes('<<<<<<<'), 'the markers reached the session');
  assert.ok(lines.some((l) => l.includes('conflict markers')), 'the log does not name the markers');
  writeFileSync(file, good.replace('<h2>One</h2>', '<h2>Uno</h2>'));
  await until(() => authority.text.includes('<h2>Uno</h2>') && errors.at(-1) === null, 'the resolved file to be taken');
  await until(() => readFileSync(file, 'utf8') === authority.text, 'the session text to be written');
  assert.equal(await disk.flush(), true, 'a flush reported a written edit as unwritten');
  assert.ok(authority.text.includes('Typed First slide') && authority.text.includes('Very Second slide'), 'an edit of the session was lost');
});

async function longestStall(act) {
  const used = () => {
    const { user, system } = process.cpuUsage();
    return (user + system) / 1000;
  };
  let last = performance.now(), worked = used(), longest = 0, turned = null;
  const timer = setInterval(() => {
    const now = performance.now(), cpu = used();
    longest = Math.max(longest, Math.min(now - last, cpu - worked));
    [last, worked] = [now, cpu];
    turned?.();
  }, 1);
  try {
    await act();
    await new Promise((done) => (turned = done));
  } finally {
    clearInterval(timer);
  }
  return longest;
}

async function stallsOnChain(t, texts) {
  const deck = readFileSync('test-deck-3d.html', 'utf8'), at = deck.indexOf('\n</tycho-viewer>');
  const { file, authority, disk } = setup(t, deck, { quiet: 5, latest: 20, poll: 20 });
  for (let k = 1; k <= texts; k++) disk.earlier.remember(`${deck.slice(0, at)}${'x'.repeat(k)}${deck.slice(at)}`);
  authority.enter([{ start: at, end: at, text: 'x'.repeat(texts) }], 'Ann');
  await until(() => readFileSync(file, 'utf8') === authority.text, 'the write of the last text of the chain');
  disk.start();
  const merge = await longestStall(async () => {
    writeFileSync(file, authority.text.replace('<h2', 'AGENT <h2'));
    await until(() => authority.text.includes('AGENT <h2') && readFileSync(file, 'utf8') === authority.text, 'the change of the agent to be merged', 60_000);
  });
  const stop = await longestStall(() => {
    writeFileSync(file, authority.text.replace('</body>', '<p>AGAIN</p>\n</body>'));
    return disk.stop();
  });
  assert.ok(readFileSync(file, 'utf8').includes('<p>AGAIN</p>'), 'the stop did not merge the change of the agent');
  return { merge, stop };
}

const noChmod = process.platform === 'win32' || process.getuid?.() === 0 ? 'chmod does not refuse a read or a write on Windows or to root' : false;

test('a write that keeps failing is reported with the number of unwritten operations, and the stop of the command exits nonzero', { timeout: 120_000, skip: noChmod }, async (t) => {
  const reports = [];
  const { dir, file, authority, disk } = setup(t, DECK, { quiet: 5, latest: 20, onWriteError: (e) => reports.push(e) });
  try {
    chmodSync(dir, 0o555);
    insert(authority, '<h2>One', 'ONE ');
    await until(() => reports.length > 0, 'a report of the failed write');
    assert.equal(reports[0].unwritten, 1);
    assert.ok(reports[0].message.length > 0);
    chmodSync(dir, 0o755);
    await until(() => reports.at(-1) === null && readFileSync(file, 'utf8').includes('ONE '), 'a report that the write succeeded again');
    chmodSync(dir, 0o555);
    insert(authority, '<h2>Two', 'TWO ');
    assert.equal(await disk.stop(), 1);
  } finally {
    chmodSync(dir, 0o755);
  }

  const { root, talk, config } = talkFolder(t);
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const edit = await startEdit(talk, { env: { XDG_CONFIG_HOME: config, APPDATA: config } });
  const api = (route) => `${edit.base}.session/${route}`;
  try {
    const hello = (await post(edit.port, api('hello'), { name: 'Ann' })).json();
    chmodSync(talk, 0o555);
    const at = DECK.indexOf('One');
    const answer = (await post(edit.port, api('op'), { token: hello.token, seq: 1, base: hello.v, patches: [{ start: at, end: at, text: 'X' }] })).json();
    assert.equal(answer.ok, true);
    await until(() => edit.stderr.includes('could not write'), 'the failed write in the log of the command');
    await stopEdit(edit);
    assert.equal(await edit.exited, 1);
  } finally {
    chmodSync(talk, 0o755);
    await stopEdit(edit);
  }
});

test('a symbolic link index.html is written through to its target, the mode of the file is kept, and a temporary file of an earlier run is removed', { timeout: 60_000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'slides disk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const linksAndModes = process.platform !== 'win32';
  const file = join(dir, 'index.html'), target = join(dir, 'real.html');
  const stale = join(dir, `.${linksAndModes ? 'real' : 'index'}.html.0123456789ab.tmp`), other = join(dir, 'notes.tmp');
  writeFileSync(stale, 'half a deck');
  writeFileSync(other, 'notes');
  writeFileSync(linksAndModes ? target : file, DECK);
  if (linksAndModes) {
    chmodSync(target, 0o444);
    symlinkSync('real.html', file);
  }
  const authority = new Authority(DECK, { epoch: 'E' });
  const disk = new Disk(file, authority, false, { quiet: 5, latest: 20 });
  t.after(() => disk.stop());
  assert.equal(existsSync(stale), false, 'the temporary file of an earlier run is still there');
  assert.equal(existsSync(other), true, 'a file that the disk did not write was removed');
  if (!linksAndModes) return;
  insert(authority, '<h2>One', 'ONE ');
  await until(() => readFileSync(target, 'utf8').includes('ONE '), 'the edit in the target of the link', 5000);
  assert.ok(lstatSync(file).isSymbolicLink(), 'index.html is no longer a symbolic link');
  assert.equal(statSync(target).mode & 0o777, 0o444);
});

test('a symbolic link index.html replaced by a file is merged from this file, and the edits of the session are written into it', { timeout: 60_000, skip: process.platform === 'win32' && 'a symbolic link needs a privilege on Windows' }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'slides disk-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'index.html'), target = join(dir, 'real.html'), saved = join(dir, 'agent.tmp');
  writeFileSync(target, DECK);
  symlinkSync('real.html', file);
  const authority = new Authority(DECK, { epoch: 'E' });
  const disk = new Disk(file, authority, false, { quiet: 5, latest: 20, poll: 20 });
  t.after(() => disk.stop());
  disk.start();
  writeFileSync(saved, DECK.replace('<h2>Two', 'AGENT <h2>Two'));
  renameSync(saved, file);
  await until(() => authority.text.includes('AGENT <h2>Two'), 'the change of the agent to be merged', 5000);
  insert(authority, '<h2>One', 'ANN ');
  await until(() => readFileSync(file, 'utf8') === authority.text, 'the edit of the person in index.html', 5000);
  assert.ok(!lstatSync(file).isSymbolicLink(), 'index.html is a symbolic link again');
  assert.ok(authority.text.includes('ANN <h2>One'));
});

test('a stop on a changed file that cannot be read logs the error and does not throw it', { timeout: 60_000, skip: noChmod }, async (t) => {
  const { file, authority, disk, lines } = setup(t, DECK);
  insert(authority, '<h2>One', 'ONE ');
  writeFileSync(file, DECK.replace('<h2>Two', 'AGENT <h2>Two'));
  chmodSync(file, 0o000);
  try {
    await assert.doesNotReject(disk.stop());
    assert.ok(lines.some((l) => l.includes('could not')), 'the error is not in the log');
  } finally {
    chmodSync(file, 0o644);
  }
});

