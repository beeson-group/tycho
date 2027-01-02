import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { DeviceJournals, KEEP_SYNCED, openJournals } from '../../desktop/journal.ts';
import { openProject } from '../../src/edit/project.ts';
import { apply, checksum } from '../../src/session/patch.ts';
import { startDeviceServer } from '../server/device-server.ts';
import { Device } from '../server/device.ts';
import { pictured } from '../server/picture.ts';
import { ProjectPool } from '../server/pool.ts';

const DECK = `<!doctype html>
<html><head><title>A talk</title></head>
<body>
<!--  bytes  that   stay -->
<div class="reveal"><div class="slides">
<section><h2>One</h2><p>First slide</p></section>
<section><h2>Two</h2><p>Second slide</p></section>
</div></div>
</body></html>
`;
const REPO_ROOT = resolve(import.meta.dirname, '..', '..');
const PROJECT = 'prj_talk';
const AS_ROOT = process.getuid?.() === 0 && 'root reads and writes every file';
const running = [];
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(holds, what, ms = 10_000) {
  for (const end = performance.now() + ms; !holds(); await sleep(10)) assert.ok(performance.now() < end, `timed out waiting for ${what}`);
}

function folder(t) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'tycho-journal-')));
  t.after(async () => {
    for (const close of running.splice(0)) await close();
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function talkIn(dir) {
  mkdirSync(join(dir, 'talk'));
  writeFileSync(join(dir, 'talk', 'index.html'), DECK);
  return dir;
}

function start(dir, spoil = () => {}, inApp = true) {
  const lines = [];
  const log = (line) => lines.push(line);
  const journals = new DeviceJournals(join(dir, 'journal'), log);
  spoil(journals);
  const session = openProject({ root: join(dir, 'talk'), managed: true, ...(inApp && { journal: journals.of(PROJECT) }), log });
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await session.close();
    journals.close();
  };
  running.push(close);
  const index = join(dir, 'talk', 'index.html');
  const type = (after, letters, person = 'person_ann') => {
    for (const letter of letters) {
      const at = session.authority.text.indexOf(after) + after.length;
      assert.ok(session.authority.enter([{ start: at, end: at, text: letter }], person).answer.ok);
      after += letter;
    }
  };
  return { session, journals, lines, close, type, index, read: () => readFileSync(index, 'utf8') };
}

function killed(t, dir) {
  const copy = folder(t);
  cpSync(dir, copy, { recursive: true });
  return copy;
}

function damage(dir, table, holds = null, nth = 0) {
  const file = join(dir, 'journal', 'journal.sqlite');
  const database = new DatabaseSync(file);
  database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const { rootpage } = database.prepare('SELECT rootpage FROM sqlite_master WHERE name = ?').get(table);
  const { page_size: size } = database.prepare('PRAGMA page_size').get();
  database.close();
  const bytes = readFileSync(file);
  const pages = Array.from({ length: bytes.length / size }, (_, n) => n + 1);
  const found = holds ? pages.filter((page) => page !== rootpage && holds(bytes.subarray((page - 1) * size, page * size))) : [rootpage];
  if (nth >= found.length) return false;
  const fd = openSync(file, 'r+');
  writeSync(fd, Buffer.alloc(size, 0xff), 0, size, (found[nth] - 1) * size);
  closeSync(fd);
  return true;
}

const bases = (dir) => readdirSync(join(dir, 'journal')).filter((name) => name.endsWith('.html'));

test('every confirmed change is in the talk after a kill, whether index.html has none, some, or all of the changes', async (t) => {
  const dir = talkIn(folder(t));
  const app = start(dir);
  app.type('First slide', ' typed');
  const some = app.session.authority.text;
  app.type('Second slide', ' as well', 'person_ben');
  const text = app.session.authority.text;
  assert.equal(app.read(), DECK, 'index.html is not written while text is typed');
  assert.equal(text, DECK.replace('First slide', 'First slide typed').replace('Second slide', 'Second slide as well'));
  const states = Object.entries({ none: DECK, some, all: text }).map(([what, onDisk]) => ({ what, onDisk, copy: killed(t, dir) }));
  for (const { what, onDisk, copy } of states) {
    writeFileSync(join(copy, 'talk', 'index.html'), onDisk);
    const again = start(copy);
    assert.equal(again.session.authority.text, text, `the text with ${what} of the changes in index.html`);
    assert.equal(again.session.authority.applied('person_ben'), ' as well'.length);
    await until(() => again.read() === text && !bases(copy).length, 'index.html to have every change, and the journal to be empty');
    await again.close();
    assert.equal(start(copy).session.authority.text, text);
  }
});

test('changes typed after a kill are kept through a second kill', async (t) => {
  const dir = talkIn(folder(t));
  start(dir).type('First slide', ' one');
  const second = killed(t, dir);
  start(second).type('First slide one', ' two');
  assert.match(start(killed(t, second)).session.authority.text, /First slide one two</);
});

test('a file changed by another program after a kill is merged with the changes in the journal', async (t) => {
  const dir = talkIn(folder(t));
  start(dir).type('First slide', ' typed');
  const copy = killed(t, dir);
  writeFileSync(join(copy, 'talk', 'index.html'), DECK.replace('<h2>Two</h2>', '<h2>Two, by git</h2>'));
  const again = start(copy);
  await until(() => /First slide typed</.test(again.read()) && /Two, by git</.test(again.read()), 'both changes in index.html');
  assert.equal(again.read(), DECK.replace('First slide', 'First slide typed').replace('<h2>Two</h2>', '<h2>Two, by git</h2>'));
});

test('a file that an agent saves from an earlier text while changes are only in the journal keeps both, also after a kill', async (t) => {
  const dir = talkIn(folder(t));
  const app = start(dir);
  app.type('First slide', ' one');
  await until(() => /First slide one</.test(app.read()), 'the first change in index.html');
  app.type('First slide one', ' two');
  writeFileSync(app.index, DECK.replace('<h2>Two</h2>', '<h2>Two, by the agent</h2>'));
  await until(() => /Two, by the agent</.test(app.session.authority.text), 'the change of the agent in the session');
  const copy = killed(t, dir);
  const both = DECK.replace('First slide', 'First slide one two').replace('<h2>Two</h2>', '<h2>Two, by the agent</h2>');
  assert.equal(app.session.authority.text, both);
  await until(() => app.read() === both, 'both changes in index.html');
  const again = start(copy);
  assert.equal(again.session.authority.text, both);
});

test('index.html is written about a second after the last change, not while text is typed, and at once when the app quits', async (t) => {
  const dir = talkIn(folder(t));
  const app = start(dir);
  let last = 0;
  for (let n = 0; n < 20; n++) {
    app.type('First slide', 'x');
    last = performance.now();
    await sleep(100);
    assert.equal(app.read(), DECK, 'index.html was written while text was typed');
  }
  await until(() => app.read() !== DECK, 'index.html to be written');
  const waited = performance.now() - last;
  assert.ok(waited < 2000, `index.html was written ${waited} ms after the last change`);
  assert.equal(app.read(), DECK.replace('First slide', `First slide${'x'.repeat(20)}`));
  app.type('Second slide', ' last');
  await app.close();
  assert.match(app.read(), /Second slide last</);
  assert.deepEqual(bases(dir), []);
});

test('the changes of the journal file of the edit command are taken, and are in the journal of the app with the next change', async (t) => {
  const dir = talkIn(folder(t));
  const command = openProject({ root: join(dir, 'talk'), managed: true, log: () => {} });
  running.push(() => command.close());
  const at = DECK.indexOf('First slide') + 'First slide'.length;
  command.authority.enter([{ start: at, end: at, text: ' typed' }], 'person_ann');
  const app = start(killed(t, dir));
  assert.match(app.session.authority.text, /First slide typed</);
  app.type('First slide typed', ' again');
  await app.close();
  assert.match(app.read(), /First slide typed again</);
  assert.ok(!readdirSync(join(app.index, '..', '.session')).includes('journal.jsonl'));
});

test('a journal that cannot be read is kept beside a new one, and a base that is in no journal is removed', async (t) => {
  for (const [what, spoil] of [
    [
      'a file that is not a database',
      (dir) => writeFileSync(join(dir, 'journal', 'journal.sqlite'), 'not a database, and long enough to be read as the header of one'.repeat(20)),
    ],
    ['a database with a damaged table', (dir) => damage(dir, 'bases')],
  ])
    await t.test(what, (t) => {
      const dir = folder(t);
      const lines = [];
      new DeviceJournals(join(dir, 'journal'), () => {}).close();
      spoil(dir);
      new DeviceJournals(join(dir, 'journal'), (line) => lines.push(line)).close();
      assert.equal(lines.length, 1);
      assert.equal(readdirSync(dir).filter((name) => name.startsWith('journal-unreadable-')).length, 1);
      writeFileSync(join(dir, 'journal', '0123456789ab.html'), DECK);
      new DeviceJournals(join(dir, 'journal'), () => {}).close();
      assert.deepEqual(bases(dir), []);
    });
});

test('changes that cannot be read from the journal are kept in it after index.html is written again', async (t) => {
  const dir = talkIn(folder(t));
  start(dir).type('First slide', ' typed');
  const copy = killed(t, dir);
  const [base] = bases(copy);
  writeFileSync(join(copy, 'talk', 'index.html'), DECK.replace('<h2>Two</h2>', '<h2>Two, by git</h2>'));
  writeFileSync(join(copy, 'journal', base), 'damaged');
  const again = start(copy);
  assert.equal(again.lines.filter((line) => /could not read the journal/.test(line)).length, 1);
  again.type('First slide', ' again');
  await again.close();
  assert.match(again.read(), /First slide again</);
  assert.deepEqual(bases(copy), [base]);
  const journals = new DeviceJournals(join(copy, 'journal'), () => {});
  running.push(() => journals.close());
  assert.equal(journals.run('SELECT patches FROM steps').length, ' typed'.length);
  assert.deepEqual(bases(copy), [base]);
});

test('a talk is opened from index.html when the database fails while its changes are read, and the changes are kept apart', async (t) => {
  const dir = talkIn(folder(t));
  start(dir).type('First slide', ' typed');
  const copy = killed(t, dir);
  const [base] = bases(copy);
  const again = start(copy, (journals) => {
    journals.run = (sql, ...values) => {
      if (!sql.includes('FROM steps WHERE') || !sql.startsWith('SELECT')) return DeviceJournals.prototype.run.call(journals, sql, ...values);
      throw new Error('disk I/O error');
    };
  });
  assert.equal(again.session.authority.text, DECK);
  assert.deepEqual(again.lines, [`could not read the journal of ${PROJECT}: disk I/O error`]);
  again.type('First slide', ' again');
  delete again.journals.run;
  const both = again.journals.run('SELECT project, file FROM bases ORDER BY length(project)');
  assert.equal(both.length, 2);
  assert.equal(both[0].project, PROJECT);
  assert.match(both[1].project, new RegExp(`^${PROJECT}-unreadable-\\d+$`));
  assert.equal(both[1].file, base);
  assert.equal(again.journals.run('SELECT n FROM steps WHERE project = ?', both[1].project).length, ' typed'.length);
  assert.equal(again.lines.at(-1), `the changes that could not be read were kept in the journal as ${both[1].project}`);
  assert.match(start(killed(t, copy)).session.authority.text, /First slide again</);
  await again.close();
  assert.deepEqual(bases(copy), [base]);
});

test('changes that the database failed to read once are in the talk at the next start', async (t) => {
  const dir = talkIn(folder(t));
  start(dir).type('First slide', ' typed');
  const copy = killed(t, dir);
  const again = start(copy, (journals) => {
    journals.run = () => {
      throw new Error('disk I/O error');
    };
  });
  assert.equal(again.session.authority.text, DECK);
  await again.close();
  assert.match(start(copy).session.authority.text, /First slide typed</);
});

function recorded(journals, project, letter) {
  const journal = journals.of(project);
  journal.read(DECK, () => null);
  let text = DECK;
  const at = DECK.indexOf('Second slide');
  for (let seq = 1; seq <= 12; seq++) {
    const patches = [{ start: at, end: at, text: letter.repeat(1500) }];
    text = apply(text, patches);
    journal.record({ client: 'client', seq, patches, sum: checksum(text) }, text);
  }
  assert.equal(journal.failed, false);
  return text;
}

test('a journal with a damaged table of changes is replaced at the start, and what can be read of it is in the new one', async (t) => {
  const dir = talkIn(folder(t));
  const app = start(dir);
  app.type('First slide', ' typed');
  const text = app.session.authority.text;
  recorded(app.journals, 'prj_damaged', 'a');
  const whole = recorded(app.journals, 'prj_whole', 'z');
  const ofDamagedOnly = (page) => page.includes('a'.repeat(100)) && !page.includes('z'.repeat(100));
  let nth = 0;
  for (; ; nth++) {
    const copy = killed(t, dir);
    if (!damage(copy, 'steps', ofDamagedOnly, nth)) break;
    const again = start(copy);
    assert.equal(again.session.authority.text, text);
    assert.equal(again.journals.of('prj_whole').read(DECK, () => null)?.text, whole);
    assert.equal(
      again.journals.of('prj_damaged').read(DECK, () => null),
      null,
    );
    const lines = (pattern) => again.lines.filter((line) => pattern.test(line)).length;
    assert.deepEqual([lines(/a new journal begins/), lines(/could not (take|read) the journal of prj_damaged/)], [1, 1], again.lines.join('\n'));
    const [aside] = readdirSync(copy).filter((name) => name.startsWith('journal-unreadable-'));
    const kept = new DatabaseSync(join(copy, aside, 'journal.sqlite'), { readOnly: true });
    const { file } = kept.prepare('SELECT file FROM bases WHERE project = ?').get('prj_damaged');
    kept.close();
    assert.equal(readFileSync(join(copy, aside, file), 'utf8'), DECK);
    await again.close();
    assert.deepEqual(start(copy).lines, []);
  }
  assert.ok(nth > 1, `${nth} pages were damaged`);
});

test('changes are written to the journal and not to index.html one by one after a table of changes was damaged', async (t) => {
  const dir = talkIn(folder(t));
  start(dir).type('First slide', ' typed');
  const copy = killed(t, dir);
  damage(copy, 'steps');
  const again = start(copy);
  assert.equal(again.session.authority.text, DECK);
  again.type('First slide', ' again');
  assert.equal(again.read(), DECK);
  assert.match(start(killed(t, copy)).session.authority.text, /First slide again</);
});

for (const inApp of [true, false]) {
  const which = inApp ? 'the journal of the app' : 'the journal file of the edit command';
  test(`changes in ${which} are in the talk when index.html is an earlier text and they cannot be kept in any file`, { skip: AS_ROOT }, async (t) => {
    const dir = talkIn(folder(t));
    const app = start(dir, undefined, inApp);
    app.type('First slide', ' one');
    await until(() => /First slide one</.test(app.read()), 'the first change in index.html');
    await app.session.disk.idle();
    const earlier = app.read();
    app.type('First slide one', ' two');
    await until(() => /First slide one two</.test(app.read()), 'the second change in index.html');
    await app.session.disk.idle();
    app.type('First slide one two', ' three');
    const copy = killed(t, dir);
    writeFileSync(join(copy, 'talk', 'index.html'), earlier);
    const session = join(copy, 'talk', '.session');
    const { TMPDIR } = process.env;
    process.env.TMPDIR = join(copy, 'no-folder');
    chmodSync(session, 0o500);
    let again;
    try {
      again = start(copy, undefined, inApp);
    } finally {
      chmodSync(session, 0o700);
      if (TMPDIR === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = TMPDIR;
    }
    assert.match(again.session.authority.text, /First slide one two three</);
    assert.equal(again.lines.filter((line) => /could not be kept in any file/.test(line)).length, 1, again.lines.join('\n'));
    again.type('First slide one two three', ' four');
    const second = killed(t, copy);
    await until(() => /First slide one two three four</.test(again.read()), 'every change in index.html');
    writeFileSync(join(second, 'talk', 'index.html'), DECK.replace('First slide', 'First slide one two three'));
    assert.match(start(second, undefined, inApp).session.authority.text, /First slide one two three four</);
  });
}

test('the text before the changes is written into the journal when index.html cannot be cloned', { skip: AS_ROOT }, async (t) => {
  const dir = talkIn(folder(t));
  const app = start(dir);
  chmodSync(app.index, 0o000);
  app.type('First slide', ' typed');
  chmodSync(app.index, 0o644);
  assert.deepEqual(app.lines, []);
  const copy = killed(t, dir);
  assert.equal(readFileSync(join(copy, 'journal', bases(copy)[0]), 'utf8'), DECK);
  assert.match(start(copy).session.authority.text, /First slide typed</);
});

async function serve(dataDir, lines) {
  const log = (line) => lines.push(line);
  const journals = openJournals(join(dataDir, 'journal'), log);
  const { running: server, origin, key, session } = await startDeviceServer({ dataDir, repoRoot: REPO_ROOT, userName: 'Ann', journals, log });
  running.push(async () => {
    await server.close();
    journals.close();
  });
  const headers = {
    host: new URL(origin).host,
    origin,
    'x-tycho-app': key,
    'x-slides-app': '1',
    cookie: `slides_session=${session}`,
    'content-type': 'application/json',
  };
  const send = (method, path, body) =>
    new Promise((done, fail) => {
      const req = request({ host: '127.0.0.1', port: server.port, path, method, headers }, (res) => {
        let text = '';
        res.setEncoding('utf8').on('data', (part) => (text += part));
        res.on('end', () => done({ status: res.statusCode, text }));
      });
      req.on('error', fail);
      req.end(typeof body === 'string' ? body : body && JSON.stringify(body));
    });
  const openFolder = async (dir) => {
    const { id } = JSON.parse((await send('POST', '/api/device/open', { folder: dir })).text);
    const { project } = JSON.parse((await send('GET', `/api/projects/${id}`)).text);
    return { id, session: await server.pool.get(id, project.slug, project.themeVersion) };
  };
  return { server, journals, send, openFolder };
}

async function boot(t, before = () => {}) {
  const dataDir = folder(t);
  before(dataDir);
  const lines = [];
  const { server, journals, send, openFolder } = await serve(dataDir, lines);
  const { project } = JSON.parse((await send('POST', '/api/projects', { title: 'Journal' })).text);
  const talk = join(dataDir, 'talks', 'talk-journal');
  const open = await server.pool.get(project.id, project.slug, project.themeVersion);
  const caller = { userId: 'ann', name: 'Ann', role: 'owner' };
  const post = async (route, body) => {
    const bytes = Buffer.from(JSON.stringify(body));
    const answer = await open.handle(
      { method: 'POST', path: `/p/${project.id}/${route}`, query: '', headers: { 'content-type': 'application/json' }, body: bytes, direct: false },
      route,
      caller,
    );
    assert.equal(answer.status, 200);
    return JSON.parse(answer.body);
  };
  const { token, client, v, text } = await post('.session/hello', { name: '' });
  const start = text.indexOf('</title>');
  const type = async (letters) =>
    assert.equal((await post('.session/op', { token, client, seq: 1, base: v, patches: [{ start, end: start, text: letters }] })).ok, true);
  return {
    dataDir,
    lines,
    send,
    openFolder,
    post,
    token,
    open,
    journals,
    pool: server.pool,
    id: project.id,
    talk,
    type,
    read: () => readFileSync(join(talk, 'index.html'), 'utf8'),
  };
}

test('the journal is in the data of the app and not in the folder of the talk, and is removed with the talk', async (t) => {
  const { dataDir, send, id, talk, type } = await boot(t);
  await type(' typed');
  assert.equal(bases(dataDir).length, 1);
  assert.deepEqual(
    readdirSync(talk, { recursive: true }).filter((name) => /journal|sqlite/.test(name)),
    [],
  );
  assert.ok((await send('DELETE', `/api/projects/${id}`)).status < 300);
  assert.deepEqual(bases(dataDir), []);
});

const NO_FOLDER = (dataDir) => writeFileSync(join(dataDir, 'journal'), 'a file in the place of the folder');

test('a change is confirmed only once it is in index.html when the journal cannot be written', { skip: AS_ROOT }, async (t) => {
  const { dataDir, type, read } = await boot(t);
  chmodSync(join(dataDir, 'journal'), 0o500);
  try {
    await type(' typed');
    assert.match(read(), / typed<\/title>/);
  } finally {
    chmodSync(join(dataDir, 'journal'), 0o700);
  }
});

test('a change is confirmed only once it is in index.html when the journal cannot be opened, and a talk can be deleted', async (t) => {
  const { lines, send, id, type, read } = await boot(t, NO_FOLDER);
  await type(' typed');
  assert.match(read(), / typed<\/title>/);
  assert.equal(lines.filter((line) => /journal/.test(line)).length, 1, lines.join('\n'));
  assert.ok((await send('DELETE', `/api/projects/${id}`)).status < 300);
});

test('each route that changes the text answers only once the change is in index.html when the journal cannot be opened', async (t) => {
  const { send, post, token, open, id, talk, read } = await boot(t, NO_FOLDER);
  const files = `/api/projects/${id}`;
  const put = (html) => send('PUT', `${files}/files/index.html`, html);
  const deck = read().replace('</title>', '</title>\n<link rel="icon" href="figures/one/a.png">');
  mkdirSync(join(talk, 'figures', 'one'), { recursive: true });
  writeFileSync(join(talk, 'figures', 'one', 'a.png'), 'an image');
  const changed = async (what, change, now) => {
    const answer = await change();
    const onDisk = read();
    assert.ok(answer.status === undefined || answer.status === 200, `${what}: ${answer.text}`);
    assert.ok(onDisk.includes(now), `${what} was confirmed before it was in index.html`);
    return answer;
  };
  await changed('a save of index.html', () => put(deck), 'figures/one/a.png');
  await changed('a renamed file', () => send('POST', `${files}/files-rename`, { from: 'figures/one/a.png', to: 'figures/one/b.png' }), 'figures/one/b.png');
  await changed('a renamed folder', () => send('POST', `${files}/folders-rename`, { from: 'figures/one', to: 'figures/two' }), 'figures/two/b.png');
  await changed('a cover', () => send('PUT', `${files}/cover`, { slide: pictured(read()).slides[0].own }), 'figures/two/b.png');
  const { id: version } = await post('.session/history/current/name', { token, name: 'Before' });
  await put(read().replace('figures/two/b.png', 'figures/two/c.png'));
  await changed('a restored version', () => post(`.session/history/${version}/restore`, { token }), 'figures/two/b.png');
  const replaced = { token, text: open.shared.text.replace('two/b.png', 'two/d.png'), time: 1, v: open.shared.version };
  await changed('a replaced slide', () => post('.session/history/replace', replaced), 'figures/two/d.png');
});

test('a save of index.html is answered with the version that was saved, also when another change comes while it is written', async (t) => {
  const { send, open, id, read } = await boot(t, NO_FOLDER);
  const saved = read().replace('</title>', ' saved</title>');
  const { flush } = open.disk;
  open.disk.flush = () => {
    open.authority.enter([{ start: 0, end: 0, text: '<!-- another change -->' }], 'person_ben');
    return flush.call(open.disk);
  };
  const { status, text } = await send('PUT', `/api/projects/${id}/files/index.html`, saved);
  assert.equal(status, 200);
  assert.equal(JSON.parse(text).sha256, createHash('sha256').update(saved).digest('hex'));
  assert.match(read(), /another change/);
});

test('the newer changes of a page are confirmed only once they are in index.html when the journal cannot be written', async (t) => {
  const dir = talkIn(folder(t));
  const first = start(dir);
  first.type('First slide', ' one');
  await until(() => /First slide one</.test(first.read()), 'the first change in index.html');
  await first.session.disk.idle();
  const earlier = first.read();
  first.type('First slide one', ' two');
  const past = [first.session.authority.version];
  await first.close();
  writeFileSync(first.index, earlier);
  const journal = { failed: true, read: () => null, record() {}, taken() {}, written() {}, empty() {} };
  const session = openProject({ root: join(dir, 'talk'), managed: true, journal, log: () => {} });
  running.push(() => session.close());
  const hello = async (more) => {
    const body = Buffer.from(JSON.stringify({ name: 'Ann', was: 'page', past, ...more }));
    const caller = { userId: 'ann', name: 'Ann', role: 'owner' };
    const headers = { 'content-type': 'application/json' };
    return JSON.parse((await session.handle({ method: 'POST', path: '/', query: '', headers, body, direct: false }, '.session/hello', caller)).body);
  };
  const { fork, text } = await hello({});
  assert.equal(text, earlier);
  const at = text.indexOf('First slide one') + 'First slide one'.length;
  const answer = await hello({ newer: { fork, sum: checksum(text), patches: [{ start: at, end: at, text: ' two' }] } });
  assert.match(readFileSync(first.index, 'utf8'), /First slide one two</);
  assert.match(answer.text, /First slide one two</);
});

const stop = async () => {
  for (const close of running.splice(0)) await close();
};
const left = (journals) => journals.run('SELECT project FROM bases ORDER BY project').map(({ project }) => project);
const DAY = 86_400_000;

async function unplugged(t, app) {
  const place = talkIn(folder(t));
  const dir = join(place, 'talk');
  const { id, session } = await app.openFolder(dir);
  renameSync(dir, join(place, 'unplugged'));
  const at = DECK.indexOf('First slide') + 'First slide'.length;
  assert.ok(session.authority.enter([{ start: at, end: at, text: ' typed' }], 'person_ann').answer.ok);
  const plugIn = () => {
    renameSync(join(place, 'unplugged'), dir);
    assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), DECK);
  };
  const isTyped = async ({ session: again }) => {
    assert.match(again.authority.text, /First slide typed</);
    await again.disk.flush();
    assert.match(readFileSync(join(dir, 'index.html'), 'utf8'), /First slide typed</);
  };
  return { id, dir, place, plugIn, isTyped };
}

for (const kept of [true, false])
  test(`changes to a folder that is gone are in the talk when it is removed from the list and the folder is opened again, ${kept ? 'with' : 'without'} a temporary folder`, async (t) => {
    const app = await boot(t);
    const { id, dir, place, plugIn, isTyped } = await unplugged(t, app);
    const { TMPDIR } = process.env;
    process.env.TMPDIR = join(place, 'tmp');
    if (kept) mkdirSync(join(place, 'tmp'));
    try {
      assert.ok((await app.send('DELETE', `/api/projects/${id}`)).status < 300);
    } finally {
      if (TMPDIR === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = TMPDIR;
    }
    plugIn();
    const again = await app.openFolder(dir);
    assert.equal(again.id, id);
    await isTyped(again);
  });

test('changes to a folder that is gone are in the talk when the folder is opened again under another identifier', async (t) => {
  const app = await boot(t);
  const { id, dir, plugIn, isTyped } = await unplugged(t, app);
  await stop();
  rmSync(join(app.dataDir, 'store.json'));
  plugIn();
  const again = await (await serve(app.dataDir, app.lines)).openFolder(dir);
  assert.notEqual(again.id, id);
  await isTyped(again);
});

test('the journal of a deleted talk is removed with its folder, and 30 days after its last change when the folder is kept', async (t) => {
  const { dataDir, lines, send, id: own, openFolder, pool, journals } = await boot(t);
  const { id: opened } = await openFolder(join(talkIn(folder(t)), 'talk'));
  for (const id of [own, opened]) {
    assert.ok((await send('DELETE', `/api/projects/${id}`)).status < 300);
    recorded(journals, id, 'a');
    await pool.remove(id);
  }
  assert.deepEqual(left(journals), [opened]);
  await stop();
  const second = await serve(dataDir, lines);
  await second.server.purgeDeleted();
  assert.deepEqual(left(second.journals), [opened]);
  second.journals.run('UPDATE steps SET at = at - ?', 30 * DAY);
  await stop();
  const third = await serve(dataDir, lines);
  await third.server.purgeDeleted();
  assert.deepEqual(left(third.journals), []);
  assert.deepEqual(bases(dataDir), []);
});

test('a talk is removed when its journal cannot be emptied, and what is left of it is removed at the next start', async (t) => {
  const { dataDir, lines, type, id, pool, journals, talk } = await boot(t);
  await type(' typed');
  journals.forget = () => {
    throw new Error('disk I/O error');
  };
  await pool.remove(id);
  assert.ok(!existsSync(talk));
  assert.deepEqual(JSON.parse(readFileSync(join(dataDir, 'device.json'), 'utf8')).folders, {});
  assert.equal(lines.filter((line) => line === `could not remove the journal of ${id}: disk I/O error`).length, 1, lines.join('\n'));
  assert.equal(bases(dataDir).length, 1);
  journals.run('UPDATE steps SET at = at - ?', 30 * DAY);
  await stop();
  await (await serve(dataDir, lines)).server.purgeDeleted();
  assert.deepEqual(bases(dataDir), []);
});

test('only journals that are older than 30 days are removed, and only of talks that the app does not know', async (t) => {
  const dir = folder(t);
  const known = join(dir, 'known');
  mkdirSync(known);
  const device = new Device(dir);
  const journals = new DeviceJournals(join(dir, 'journal'), assert.fail);
  running.push(() => journals.close());
  const old = ['prj_known', 'prj_known-unreadable-1', 'prj_gone', 'prj_gone-unreadable-1'];
  for (const project of old) recorded(journals, project, 'a');
  journals.run('UPDATE steps SET at = at - ? WHERE n > 1', 30 * DAY);
  journals.run('UPDATE steps SET at = at - ? WHERE n = 1', 60 * DAY);
  recorded(journals, 'prj_new', 'a');
  journals.run("UPDATE steps SET at = at - ? WHERE project = 'prj_new'", 29 * DAY);
  const pool = new ProjectPool({ idleEvictMs: 0 }, assert.fail, device, journals);
  pool.removeOldJournals();
  assert.deepEqual(left(journals), [...old, 'prj_new'].sort(), 'nothing is removed while the list of the talks does not exist');
  device.add('prj_known', known);
  pool.removeOldJournals();
  assert.deepEqual(left(journals), ['prj_known', 'prj_known-unreadable-1', 'prj_new']);
  assert.equal(bases(dir).length, 3);
});

test('the server of the desktop app starts when the journal cannot be opened, and logs the reason once', { timeout: 60_000 }, async (t) => {
  const dataDir = folder(t);
  NO_FOLDER(dataDir);
  const code = `
    process.parentPort = { on: (_event, run) => process.on('message', (data) => run({ data })), postMessage: (message) => process.send(message) };
    await import('${pathToFileURL(join(REPO_ROOT, 'desktop', 'server.ts'))}');
    process.send({ name: 'ready' });`;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', code], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  t.after(() => child.kill());
  let errors = '';
  child.stderr.setEncoding('utf8').on('data', (part) => (errors += part));
  const ended = new Promise((done) => child.once('close', done));
  const names = [];
  child.on('message', ({ name }) => {
    names.push(name);
    if (name === 'ready') child.send({ name: 'start', dataDir, repoRoot: REPO_ROOT });
    if (name === 'started') child.send({ name: 'stop' });
  });
  assert.equal(await ended, 0, errors);
  assert.ok(names.includes('started'), errors);
  assert.equal(errors.split('\n').filter((line) => /journal/.test(line)).length, 1, errors);
});

test('a journal and the state of the sync are written together or not at all', (t) => {
  const journals = new DeviceJournals(folder(t), () => {});
  t.after(() => journals.close());
  const states = () => journals.run('SELECT name FROM synced ORDER BY name').map(({ name }) => name);
  const keep = (name) => journals.run(KEEP_SYNCED, PROJECT, 'state', name, '{}');
  assert.throws(() =>
    journals.together(() => {
      keep('one');
      journals.together(() => keep('two'));
      throw new Error('the second half failed');
    }),
  );
  assert.deepEqual(states(), []);
  journals.together(() => {
    keep('one');
    assert.throws(() =>
      journals.together(() => {
        keep('two');
        throw new Error('the inner half failed');
      }),
    );
  });
  assert.deepEqual(states(), ['one']);
});
