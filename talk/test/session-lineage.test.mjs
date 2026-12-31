import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { apply, Authority, checksum, Lineage, Replica } from '../theme/edit.mjs';
import { Device, olderText, Server } from './helpers/devices.mjs';

function folder(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'slides lineage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'lineage.jsonl');
  return {
    file,
    open: (v, text) => new Lineage(file, v, text, text, assert.fail),
  };
}

test('a replica sends what its last common text has beyond an older text of the server, and keeps it', () => {
  const page = new Replica('page', 'one', 'E.4');
  page.receive({
    client: 'other',
    seq: 1,
    by: 'O',
    v: 'E.5',
    patches: [{ start: 3, end: 3, text: ' two' }],
    sum: checksum('one two'),
  });
  page.edit('one two three');
  const request = page.outgoing();
  assert.deepEqual(page.lineage, ['E.5']);
  const { sum, patches, sent } = page.newerThan('E.4', 'one', request.seq);
  assert.equal(sum, checksum('one'));
  assert.equal(apply('one', patches), 'one two');
  assert.equal(apply('one two', sent), 'one two three');
  assert.equal(page.newerThan('E.4', 'one').sent, undefined, 'an operation that never reached the server is not sent as a newer edit');
  page.resync('one two three', 'F.1', request.seq);
  assert.equal(page.mine, 'one two three');
  assert.equal(page.outgoing(), null);
});

test('an operation counts as applied only while the server knows the version that contains it', () => {
  const known = new Set(['E.2']);
  const a = new Authority('abc', {
    epoch: 'F',
    applied: [
      ['in', 3, 'E.2'],
      ['out', 4, 'E.3'],
      ['old', 5],
    ],
    knows: (v) => known.has(v),
  });
  assert.deepEqual(
    ['in', 'out', 'old'].map((client) => a.applied(client)),
    [3, undefined, 5],
  );
  assert.deepEqual(
    ['in', 'out', 'old', 'nobody'].map((client) => a.missing(client)),
    [null, { seq: 4, v: 'E.3' }, null, null],
  );
  a.restored('out');
  known.add('F.0');
  assert.equal(a.applied('out'), 4);
});

test('the versions after an older text are forgotten, and the versions before a change by another program are kept', (t) => {
  const { file, open } = folder(t);
  const first = open('A.0', 'one');
  first.written('A.3', 'one two');
  first.written('A.7', 'one two three');
  const older = open('B.0', 'one two');
  assert.deepEqual([older.knows('A.3'), older.knows('A.4'), older.knows('B.9'), older.knows('X.0')], [true, false, true, false]);
  assert.deepEqual(older.past, ['A.3']);
  assert.deepEqual(older.fork(['A.7']), { v: 'A.3', text: 'one two' });
  assert.equal(older.fork(['X.7']), null);
  older.written('B.2', 'one two four');
  const changed = open('C.0', 'by another program');
  assert.deepEqual([changed.knows('A.3'), changed.knows('B.2'), changed.knows('A.7')], [true, true, false]);
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 5);
});

test('the text for a page contains the sent operations that its own text has, and no others', (t) => {
  const { open } = folder(t);
  open('A.0', 'one').written('A.1', 'one two');
  const lineage = open('B.0', 'one');
  lineage.learn(['A.0'], 'one', 'A.0', {
    v: 'A.2',
    patches: [{ start: 0, end: 0, text: 'zero ' }],
  });
  assert.equal(lineage.fork(['A.1']).text, 'one');
  assert.equal(lineage.fork(['A.2']).text, 'zero one');
  lineage.learn(['A.1'], 'one two', 'A.0');
  assert.deepEqual(lineage.fork(['A.3']), { v: 'A.1', text: 'zero one two' });
  lineage.learn(['A.3'], 'zero one two three', 'A.1');
  assert.deepEqual(lineage.fork(['A.4']), {
    v: 'A.3',
    text: 'zero one two three',
  });
  assert.ok(lineage.knows('A.2'));
});

for (const putBack of [true, false]) {
  test(
    `every edit of three devices is in the file once after a restart ${putBack ? 'with an older text' : 'with the same text'}`,
    { timeout: 60_000 },
    async () => {
      for (const seed of [1, 2, 3, 4, 5, 16, 41, 107]) {
        const { lost, doubled, same, apart } = await olderText(seed, {
          newer: 60,
          after: 15,
          putBack,
          apart: true,
        });
        assert.deepEqual({ lost, doubled, same, apart }, { lost: 0, doubled: 0, same: true, apart: false }, `seed ${seed}`);
      }
    },
  );
}

for (const putBack of [true, false]) {
  test(`edits that a crash left in the journal are kept ${putBack ? 'in a file of the session when an older text is put back, and the page brings its newer edits' : 'when index.html is as the crash left it'}`, async (t) => {
    const server = new Server();
    t.after(() => server.remove());
    const page = new Device('Ann');
    const type = async (words) => {
      page.replica.edit(page.replica.mine.replace('slide 0', `slide 0 ${words}`));
      await page.step(server);
      await page.step(server);
      return server.copy();
    };
    await page.hello(server);
    const older = await type('one');
    const newer = await type('two');
    await server.close();
    const at = newer.indexOf('two');
    const journal = { base: newer, applied: [['another', 1]], patches: [{ start: at, end: at, text: 'three ' }] };
    writeFileSync(join(server.session, 'journal.jsonl'), `\n${JSON.stringify(journal)}`);
    if (putBack) writeFileSync(server.file, older);
    server.open();
    page.online = false;
    for (let i = 0; i < 4; i++) await page.step(server);
    const kept = readdirSync(server.session).filter((name) => name.startsWith('unwritten-'));
    assert.equal(await server.copy(), putBack ? newer : apply(newer, journal.patches));
    assert.equal(page.replica.mine, readFileSync(server.file, 'utf8'));
    assert.equal(page.apart, false);
    assert.deepEqual(
      kept.map((name) => readFileSync(join(server.session, name), 'utf8')),
      putBack ? [apply(newer, journal.patches)] : [],
    );
  });
}
