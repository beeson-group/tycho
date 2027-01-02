import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs, { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Authority, Comments, checksum, diff, slidesOf, startTagAt } from '../theme/edit.mjs';
import { DECK, post, raw, startEdit, stopEdit, talkFolder } from './helpers/session.mjs';

const ANN = 'AnnAnnAnnAnnAnnAnnAnn1';
const BO = 'BoBoBoBoBoBoBoBoBoBoBo';

const opened = new Map();
function sessionDir(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'slides comments-')));
  opened.set(dir, []);
  t.after(() => {
    for (const comments of opened.get(dir)) comments.stopSync();
    opened.delete(dir);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function open(dir, text, options = {}, found = null) {
  const { authority: authorityOptions, ...rest } = options;
  const authority = new Authority(text, authorityOptions);
  const logged = [];
  const comments = new Comments(dir, authority, found, { log: (m) => logged.push(m), ...rest });
  opened.get(dir).push(comments);
  return { authority, comments, logged };
}

const replace = (authority, from, to) => authority.enter(diff(authority.text, authority.text.replace(from, to)), ANN);
const tagRange = (text, open) => {
  const t = startTagAt(text, text.indexOf(open));
  return { start: t.start, end: t.end };
};
const slideRange = (text, inside) => {
  const at = text.indexOf(inside);
  const s = slidesOf(text).find((x) => x.start <= at && at < x.end);
  return { start: s.start, end: s.open };
};
const reads = (text, anchor, what) => assert.equal(anchor && text.slice(anchor.start, anchor.start + what.length), what);
const onDeck = (authority, text) => ({ base: authority.version, anchor: null, slide: null, text });
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

test('a thread is anchored on the text that the page read, and moved to the current text', (t) => {
  const { authority, comments } = open(sessionDir(t), DECK);
  const base = authority.version;
  const read = authority.text;
  replace(authority, '<h2>One</h2>', '<h2>One</h2>\n  <p>New</p>');
  const thread = comments.add(ANN, { base, anchor: tagRange(read, '<p>Second'), slide: slideRange(read, 'Second'), text: `Look @{${BO}} @{${BO}}` });
  reads(authority.text, thread.anchor, '<p>Second slide</p>');
  reads(authority.text, thread.slide, '<section>\n  <h2>Two');
  assert.equal(thread.anchor.tag, 'p');
  assert.deepEqual([thread.author, thread.text, thread.replies, thread.mentions], [ANN, `Look @{${BO}} @{${BO}}`, [], [BO]]);
  const onSlide = comments.add(BO, { base, anchor: null, slide: slideRange(read, 'Second'), text: 'Slide' });
  assert.deepEqual([onSlide.anchor, onSlide.slide], [thread.slide, thread.slide]);
  const deck = comments.add(BO, onDeck(authority, 'Deck'));
  assert.deepEqual([deck.anchor, deck.slide], [null, null]);
  const bare = comments.add(BO, { base: authority.version, anchor: tagRange(authority.text, '<p>New'), slide: null, text: 'x' });
  reads(authority.text, bare.slide, '<section>\n  <h2>One');
  assert.deepEqual(comments.list(ANN).comments.map((c) => c.id), [thread.id, onSlide.id, deck.id, bare.id]);
  assert.equal(comments.list(ANN).at, authority.version);
});

test('a thread is refused for anchors that are not start tags, a stale base, and a text out of bounds', (t) => {
  const { authority, comments } = open(sessionDir(t), DECK, { authority: { maxOps: 2 } });
  const text = authority.text;
  const ok = { base: authority.version, anchor: tagRange(text, '<p>Second'), slide: slideRange(text, 'Second'), text: 'x' };
  const status = (body) => comments.add(ANN, body).status ?? 200;
  assert.equal(status({ ...ok, anchor: { start: ok.anchor.start + 1, end: ok.anchor.end } }), 400);
  assert.equal(status({ ...ok, anchor: { start: ok.anchor.start, end: ok.anchor.end + 1 } }), 400);
  assert.equal(status({ ...ok, anchor: { start: 0, end: 'x' } }), 400);
  assert.equal(status({ ...ok, anchor: [] }), 400);
  assert.equal(status({ ...ok, slide: tagRange(text, '<h2>Two') }), 400);
  assert.equal(status({ ...ok, slide: slideRange(text, 'First') }), 400);
  assert.equal(status({ ...ok, base: 'nope.0' }), 409);
  assert.equal(status({ ...ok, base: 7 }), 409);
  assert.equal(status({ ...ok, text: '  ' }), 400);
  assert.equal(status({ ...ok, text: null }), 400);
  assert.equal(status({ ...ok, text: 'é'.repeat(4001) }), 413);
  assert.equal(status({ ...ok, text: 'é'.repeat(4000) }), 200);
  assert.equal(status({ ...ok, text: '😀'.repeat(4001) }), 413);
  assert.equal(status({ ...ok, text: '😀'.repeat(4000) }), 200, 'an emoji counts as one character, not as its two UTF-16 code units');
  const people = Array.from({ length: 51 }, (_, i) => `@{${`${i}`.padStart(22, 'P')}}`);
  assert.deepEqual(comments.add(ANN, { ...ok, text: people.join(' ') }), { status: 413, error: 'the comment has more than 50 mentions' });
  assert.equal(status({ ...ok, text: people.slice(1).join(' ') }), 200);
  for (let i = 0; i < 3; i++) replace(authority, /First slide[^<]*/, `First slide ${i}`);
  assert.equal(status(ok), 409, 'the base is older than the log');
});

test('a thread takes replies, edits, deletes, a resolve, and a reopen, within its limits', (t) => {
  const { authority, comments } = open(sessionDir(t), DECK, { maxBytes: 60_000 });
  const thread = comments.add(ANN, onDeck(authority, 'Question'));
  const replied = comments.reply(thread.id, BO, { text: `Answer @{${ANN}}` });
  const reply = replied.replies[0];
  assert.deepEqual([reply.author, reply.text, replied.mentions], [BO, `Answer @{${ANN}}`, [ANN]]);
  assert.equal(comments.edit(thread.id, BO, { text: 'Not mine' }).status, 403);
  assert.equal(comments.edit(thread.id, ANN, { text: 'Question, edited' }).text, 'Question, edited');
  assert.equal(typeof comments.list(ANN).comments[0].edited, 'number');
  assert.equal(comments.edit(thread.id, BO, { reply: reply.id, text: 'Answer, edited' }).replies[0].text, 'Answer, edited');
  assert.equal(comments.edit(thread.id, BO, { reply: 'nope', text: 'x' }).status, 404);
  assert.equal(comments.edit(thread.id, ANN, { text: '' }).status, 400);
  assert.equal(comments.remove(thread.id, ANN, { reply: reply.id }).status, 403);
  assert.deepEqual(comments.remove(thread.id, BO, { reply: reply.id }).replies, []);
  assert.equal(comments.resolve(thread.id, BO, true).resolved.by, BO);
  assert.equal(comments.resolve(thread.id, ANN, false).resolved, undefined);
  assert.equal(comments.reply('nope', BO, { text: 'x' }).status, 404);
  for (let i = 0; i < 200; i++) assert.equal(comments.reply(thread.id, BO, { text: `r${i}` }).replies.length, i + 1);
  assert.equal(comments.reply(thread.id, BO, { text: 'one too many' }).status, 409);
  let added = 0;
  while (comments.add(ANN, onDeck(authority, 'x'.repeat(4000))).id) added++;
  const size = Buffer.byteLength(JSON.stringify(comments.list(ANN).comments));
  assert.ok(added > 0 && size <= 60_000 && size + 4000 > 60_000, `${added} threads of ${size} bytes`);
  assert.equal(comments.add(ANN, onDeck(authority, 'x'.repeat(4000))).status, 413);
  assert.equal(comments.remove(thread.id, BO, {}).status, 403);
  assert.equal(comments.remove(thread.id, ANN, {}), null);
  assert.equal(comments.list(ANN).comments.length, added);
  assert.ok(comments.add(ANN, onDeck(authority, 'x'.repeat(4000))).id, 'a delete gives the bytes back');
});

test('the mentions of a thread are read from the texts of its comments, and an edit or a delete that takes out an @name takes out its mention', (t) => {
  const { authority, comments } = open(sessionDir(t), DECK);
  const CY = 'CyCyCyCyCyCyCyCyCyCyCy';
  const thread = comments.add(ANN, { ...onDeck(authority, `For @{${BO}}`), mentions: [CY] });
  assert.deepEqual(thread.mentions, [BO]);
  const reply = comments.reply(thread.id, CY, { text: `cc @{${ANN}} and @\u2060{${CY}}`, mentions: [CY] }).replies[0];
  assert.deepEqual(comments.list(ANN).comments[0].mentions, [BO, ANN], 'a brace typed after an @ by hand is not a mention');
  assert.deepEqual(comments.edit(thread.id, ANN, { text: 'For nobody' }).mentions, [ANN]);
  assert.deepEqual(comments.remove(thread.id, CY, { reply: reply.id }).mentions, []);
});

test('a thread of a removed slide is attached again by an undo, also after a restart, and not by an equal element added elsewhere', (t) => {
  const dir = sessionDir(t);
  const notes = '<section>\n  <h2></h2>\n  <p>Notes</p>\n</section>\n';
  const deck = DECK.replace('</body>', `${notes}</body>`);
  const first = open(dir, deck);
  const slide = slideRange(deck, '<h2></h2>');
  const base = first.authority.version;
  first.comments.add(ANN, { base, anchor: tagRange(deck, '<h2></h2>'), slide, text: 'heading' });
  first.comments.add(ANN, { base, anchor: null, slide, text: 'slide' });
  replace(first.authority, notes, '');
  const gone = (comments) => comments.list(ANN).comments.forEach((c) => assert.deepEqual([c.anchor, c.slide, !!c.removed], [null, null, true], c.text));
  gone(first.comments);
  first.comments.stopSync();
  const again = open(dir, first.authority.text);
  gone(again.comments);
  again.authority.enter(diff(again.authority.text, deck), ANN);
  const [heading, onSlide] = again.comments.list(ANN).comments;
  reads(deck, heading.anchor, '<h2></h2>\n  <p>Notes');
  reads(deck, heading.slide, '<section>\n  <h2></h2>\n  <p>Notes');
  assert.equal(heading.removed, undefined);
  reads(deck, onSlide.anchor, '<section>\n  <h2></h2>\n  <p>Notes');
  assert.equal(onSlide.removed, undefined);
  replace(again.authority, notes, '');
  replace(again.authority, 'First slide', 'First slide, longer');
  replace(again.authority, '</body>', '<section>\n  <h2></h2>\n  <p></p>\n</section>\n</body>');
  gone(again.comments);
  replace(again.authority, '<h2>Two</h2>', '<h2>Two</h2>\n  <h2></h2>');
  gone(again.comments);
});

test('a thread of a removed element longer than 4 kB keeps its check in the file, by which an undo after a restart attaches it again', (t) => {
  const dir = sessionDir(t);
  const long = `<pre><code>${'y'.repeat(12_000)}</code></pre>`;
  const deck = DECK.replace('<p>Second slide</p>', `<p>Second slide</p>\n  ${long}`);
  const first = open(dir, deck);
  first.comments.add(ANN, { base: first.authority.version, anchor: tagRange(deck, '<pre>'), slide: slideRange(deck, '<pre>'), text: 'code' });
  replace(first.authority, `\n  ${long}`, '');
  first.comments.stopSync();
  const data = readJson(join(dir, 'comments.json'));
  const [saved] = data.comments;
  assert.deepEqual(saved.removed, { text: { tag: '<pre>', sum: checksum(long) } });
  const other = sessionDir(t);
  writeFileSync(join(other, 'comments.json'), JSON.stringify({ ...data, comments: [{ ...saved, removed: { text: { tag: '<pre>', sum: 'x' } } }] }));
  const refused = open(other, first.authority.text);
  assert.deepEqual([refused.comments.list(ANN).comments, refused.comments.shared().comments.length], [[], 1]);
  const again = open(dir, first.authority.text);
  const [kept] = again.comments.list(ANN).comments;
  reads(first.authority.text, kept.anchor, '<section>\n  <h2>Two');
  assert.deepEqual(kept.removed, saved.removed);
  again.authority.enter(diff(again.authority.text, deck), ANN);
  const [thread] = again.comments.list(ANN).comments;
  reads(deck, thread.anchor, '<pre><code>yyy');
  assert.equal(thread.removed, undefined);
});

test('a change of a thread is in the file before it is answered', (t) => {
  const dir = sessionDir(t);
  const file = join(dir, 'comments.json');
  const { authority, comments } = open(dir, DECK);
  const saved = () => readJson(file)?.comments ?? [];
  const thread = comments.add(ANN, onDeck(authority, 'Question'));
  assert.deepEqual(saved().map((c) => c.text), ['Question']);
  const reply = comments.reply(thread.id, BO, { text: 'Answer' }).replies[0];
  assert.deepEqual(saved()[0].replies.map((r) => r.text), ['Answer']);
  comments.edit(thread.id, ANN, { text: 'Question, edited' });
  assert.equal(saved()[0].text, 'Question, edited');
  comments.resolve(thread.id, BO, true);
  assert.equal(saved()[0].resolved.by, BO);
  comments.resolve(thread.id, ANN, false);
  assert.equal(saved()[0].resolved, undefined);
  comments.remove(thread.id, BO, { reply: reply.id });
  assert.deepEqual(saved()[0].replies, []);
  comments.remove(thread.id, ANN, {});
  assert.deepEqual(saved(), []);
});

test('a change of a thread that cannot be written is taken back and refused', (t) => {
  const dir = sessionDir(t);
  const file = join(dir, 'comments.json');
  const { authority, comments, logged } = open(dir, DECK);
  const thread = comments.add(ANN, onDeck(authority, 'Question'));
  const reply = comments.reply(thread.id, BO, { text: `Answer @{${ANN}}` }).replies[0];
  const before = structuredClone(comments.list(ANN));
  const bytes = comments.bytes;
  let told = 0;
  comments.onChange(() => told++);
  fs.chmodSync(dir, 0o555);
  try {
    try {
      writeFileSync(join(dir, 'probe'), '');
      return t.skip('the folder cannot be made read only here, e.g. on Windows');
    } catch {}
    const refused = (x, error) => assert.deepEqual(x, { status: 503, error });
    refused(comments.add(ANN, onDeck(authority, 'Lost')), 'The host could not save the comment');
    refused(comments.reply(thread.id, ANN, { text: `Lost @{${BO}}` }), 'The host could not save the comment');
    refused(comments.edit(thread.id, ANN, { text: `Lost @{${BO}}` }), 'The host could not save the comment');
    refused(comments.edit(thread.id, BO, { reply: reply.id, text: 'Lost, and a longer text' }), 'The host could not save the comment');
    refused(comments.remove(thread.id, BO, { reply: reply.id }), 'The host could not delete the comment');
    refused(comments.remove(thread.id, ANN, {}), 'The host could not delete the comment');
    refused(comments.resolve(thread.id, BO, true), 'The host could not resolve the thread');
    assert.deepEqual(comments.list(ANN), before);
    assert.equal(comments.bytes, bytes, 'the bytes counted for the limit');
    assert.equal(told, 0);
    assert.match(logged.join('\n'), /could not write/);
    fs.chmodSync(dir, 0o755);
    assert.equal(comments.resolve(thread.id, BO, true).resolved.by, BO);
    fs.chmodSync(dir, 0o555);
    refused(comments.resolve(thread.id, BO, false), 'The host could not reopen the thread');
  } finally {
    fs.chmodSync(dir, 0o755);
  }
  assert.deepEqual(readJson(file).comments.map((c) => [c.text, c.replies.length, !!c.resolved]), [['Question', 1, true]]);
});

test('a stop or a change of a thread while a write waits for its temporary file keeps its text', { timeout: 60_000 }, async (t) => {
  const dir = sessionDir(t);
  const { authority, comments } = open(dir, DECK, { every: 0 });
  const write = comments.write;
  const begun = new Promise((done) => {
    comments.write = function () {
      const writing = write.call(this);
      done();
      return writing;
    };
  });
  comments.add(ANN, onDeck(authority, 'first'));
  const read = comments.seen(BO, Date.now() - 5);
  const keepNodeWaiting = setInterval(() => {}, 1000);
  await begun.finally(() => clearInterval(keepNodeWaiting));
  assert.ok(comments.writing, 'a write is in progress');
  comments.add(ANN, onDeck(authority, 'second'));
  await comments.idle();
  const file = join(dir, 'comments.json');
  assert.deepEqual(readJson(file).comments.map((c) => c.text), ['first', 'second'], 'the older text of the write is not renamed over the file');
  const late = comments.seen(ANN, Date.now());
  comments.stopSync();
  await comments.idle();
  const saved = readJson(file);
  assert.deepEqual(saved.comments.map((c) => c.text), ['first', 'second']);
  assert.deepEqual([saved.seen[BO], saved.seen[ANN]], [read, late]);
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith('.tmp')), []);
});

test('at a start, the anchors are moved by the patches that the history found, or fall back', (t) => {
  const dir = sessionDir(t);
  const first = open(dir, DECK);
  const base = first.authority.version;
  first.comments.add(ANN, { base, anchor: tagRange(DECK, '<p>Second'), slide: slideRange(DECK, 'Second'), text: 'p' });
  first.comments.add(ANN, { base, anchor: tagRange(DECK, '<h2>One'), slide: slideRange(DECK, 'One'), text: 'h' });
  first.comments.stopSync();
  const changed = DECK.replace('<section>', '<section>\n  <h2>Zero</h2>\n</section>\n<section>').replace('<h2>One</h2>', '<h2>One</h2>\n  <p>Added</p>');
  const moved = open(dir, changed, {}, { before: DECK, patches: diff(DECK, changed) });
  const [p, h] = moved.comments.list(ANN).comments;
  reads(changed, p.anchor, '<p>Second slide</p>');
  reads(changed, p.slide, '<section>\n  <h2>Two');
  reads(changed, h.anchor, '<h2>One</h2>');
  reads(changed, h.slide, '<section>\n  <h2>One');
  assert.equal(p.removed, undefined);
  moved.comments.stopSync();
  const file = join(dir, 'comments.json');
  const saved = readJson(file);
  const edited = changed.replace('<h2>Two</h2>', '<h2>Two!</h2>');
  const third = open(dir, edited);
  const [p3, h3] = third.comments.list(ANN).comments;
  reads(edited, p3.anchor, '<p>Second slide</p>');
  reads(edited, p3.slide, '<section>\n  <h2>Two!');
  assert.equal(p3.removed, undefined);
  reads(edited, h3.anchor, '<h2>One</h2>');
  assert.equal(h3.removed, undefined);
  third.comments.stopSync();
  for (const c of saved.comments) delete c.check;
  writeFileSync(file, JSON.stringify(saved));
  const fourth = open(dir, edited);
  const [p4, h4] = fourth.comments.list(ANN).comments;
  reads(edited, p4.anchor, '<section>\n  <h2>Two!');
  assert.deepEqual(p4.removed, { text: null });
  reads(edited, h4.anchor, '<h2>One</h2>');
  assert.equal(h4.removed, undefined);
  fourth.comments.stopSync();
});

test('a file of comments that cannot be read is moved aside', async (t) => {
  for (const content of ['not json', JSON.stringify({ sum: 'x', comments: [{ text: 'bad' }], seen: {} })]) {
    await t.test(content.slice(0, 12), () => {
      const dir = sessionDir(t);
      writeFileSync(join(dir, 'comments.json'), content);
      const { comments, logged } = open(dir, DECK);
      assert.equal(logged.length, 1, logged.join('\n'));
      assert.match(logged[0], /could not be read/);
      const aside = readdirSync(dir).filter((n) => n.startsWith('comments-unreadable-'));
      assert.equal(aside.length, 1);
      assert.equal(readFileSync(join(dir, aside[0]), 'utf8'), content);
      assert.deepEqual(comments.list(ANN).comments, []);
    });
  }
});

const LIST = DECK.replace('<h2>Two</h2>', '<h2>Two</h2>\n  <p>One</p>\n  <p>Two</p>');

test('at a start after a crash, a thread is placed by the check of its element, not by its offset alone', async (t) => {
  await t.test('an element of the same name at the old offset', () => {
    const dir = sessionDir(t);
    const first = open(dir, LIST);
    first.comments.add(ANN, { base: first.authority.version, anchor: tagRange(LIST, '<p>Two'), slide: slideRange(LIST, '<p>Two'), text: 'two' });
    first.comments.stopSync();
    const shifted = LIST.replace('  <p>One</p>', '  <p>New</p>\n  <p>One</p>');
    assert.equal(shifted.indexOf('<p>One'), LIST.indexOf('<p>Two'));
    const [thread] = open(dir, shifted).comments.list(ANN).comments;
    reads(shifted, thread.anchor, '<p>Two</p>');
    reads(shifted, thread.slide, '<section>\n  <h2>Two');
    assert.equal(thread.removed, undefined);
  });

  await t.test('an element changed after the last write falls back to its slide', () => {
    const dir = sessionDir(t);
    const first = open(dir, LIST);
    first.comments.add(ANN, { base: first.authority.version, anchor: tagRange(LIST, '<p>Two'), slide: slideRange(LIST, '<p>Two'), text: 'two' });
    first.comments.stopSync();
    const edited = LIST.replace('<p>Two</p>', '<p>Two, edited</p>');
    const [thread] = open(dir, edited).comments.list(ANN).comments;
    reads(edited, thread.anchor, '<section>\n  <h2>Two');
    assert.deepEqual(thread.removed, { text: null });
  });

  await t.test('a file written without the checks is read as before', () => {
    const dir = sessionDir(t);
    const first = open(dir, LIST);
    first.comments.add(ANN, { base: first.authority.version, anchor: tagRange(LIST, '<p>Two'), slide: slideRange(LIST, '<p>Two'), text: 'two' });
    first.comments.stopSync();
    const file = join(dir, 'comments.json');
    const saved = readJson(file);
    for (const c of saved.comments) delete c.check;
    writeFileSync(file, JSON.stringify(saved));
    const edited = LIST.replace('<p>Two</p>', '<p>Two, edited</p>');
    const [thread] = open(dir, edited).comments.list(ANN).comments;
    reads(edited, thread.anchor, '<p>Two, edited</p>');
    assert.equal(thread.removed, undefined);
  });
});

test('a thread on an element of any tag name is read again at a start, and a thread that cannot be read is not shown and is kept in the file', async (t) => {
  for (const [name, open_] of [['a custom element of a long name', `<orbit-${'x'.repeat(64)}>`], ['a no-break space after the name', '<p class="lead">']]) {
    await t.test(name, () => {
      const dir = sessionDir(t);
      const deck = DECK.replace('<p>Second slide</p>', `${open_}Second slide</p>`);
      const first = open(dir, deck);
      const thread = first.comments.add(ANN, { base: first.authority.version, anchor: tagRange(deck, open_), slide: slideRange(deck, 'Second'), text: 'tag' });
      assert.ok(thread.id);
      first.comments.add(ANN, onDeck(first.authority, 'deck'));
      first.comments.stopSync();
      const again = open(dir, deck);
      assert.deepEqual(again.comments.list(ANN).comments.map((c) => c.text), ['tag', 'deck']);
      reads(deck, again.comments.list(ANN).comments[0].anchor, open_);
      assert.deepEqual(again.logged, []);
    });
  }

  await t.test('a malformed thread among good ones', () => {
    const dir = sessionDir(t);
    const first = open(dir, DECK);
    first.comments.add(ANN, onDeck(first.authority, 'kept'));
    first.comments.stopSync();
    const file = join(dir, 'comments.json');
    const saved = readJson(file);
    saved.comments.push({ id: 'bad', text: 7 });
    writeFileSync(file, JSON.stringify(saved));
    const again = open(dir, DECK);
    assert.deepEqual(again.comments.list(ANN).comments.map((c) => c.text), ['kept']);
    assert.deepEqual(again.logged, []);
    again.comments.add(ANN, onDeck(again.authority, 'new'));
    again.comments.stopSync();
    assert.deepEqual(readJson(file).comments.map((c) => c.text), ['kept', 'new', 7]);
  });

  await t.test('a thread of a removed element whose slide is malformed', () => {
    const dir = sessionDir(t);
    const first = open(dir, DECK);
    first.comments.add(ANN, onDeck(first.authority, 'kept'));
    first.comments.stopSync();
    const file = join(dir, 'comments.json');
    const saved = readJson(file);
    const [good] = saved.comments;
    const slide = '<section>\n  <p>Gone</p>\n</section>';
    const check = { tag: '<section>', sum: checksum(slide) };
    const slides = { string: slide, check, number: 7, null: null, 'check without a tag': { ...check, tag: '' }, 'check with a malformed sum': { ...check, sum: 'zz' } };
    for (const [name, value] of Object.entries(slides)) saved.comments.push({ ...good, id: name.replaceAll(' ', '-'), text: name, removed: { text: '<p>Gone</p>', slide: value } });
    writeFileSync(file, JSON.stringify(saved));
    const again = open(dir, DECK);
    assert.deepEqual(
      again.comments.list(ANN).comments.map((c) => [c.text, c.removed?.slide]),
      [['kept', undefined], ['string', slide], ['check', check]],
    );
    assert.equal(again.comments.shared().comments.length, saved.comments.length);
  });
});

test('a time of reading in the future is taken as the time now', (t) => {
  const { comments } = open(sessionDir(t), DECK, { now: () => 1_000_000 });
  assert.equal(comments.seen(BO, 5_000_000), 1_000_000);
  assert.equal(comments.list(BO).seen, 1_000_000);
});

test('a file of comments that cannot be read is copied aside when it cannot be moved, and is not written over when it cannot be copied either', async (t) => {
  const { renameSync, copyFileSync } = fs;
  const restore = () => {
    Object.assign(fs, { renameSync, copyFileSync });
    syncBuiltinESMExports();
  };
  t.after(restore);
  const locked = (what) => () => {
    throw Object.assign(new Error(`${what} is locked`), { code: 'EBUSY' });
  };
  fs.renameSync = (from, to) => (String(to).includes('unreadable') ? locked('rename')() : renameSync(from, to));
  syncBuiltinESMExports();

  await t.test('copied', () => {
    const dir = sessionDir(t);
    const file = join(dir, 'comments.json');
    writeFileSync(file, 'not json');
    const { authority, comments } = open(dir, DECK);
    const aside = readdirSync(dir).filter((n) => n.startsWith('comments-unreadable-'));
    assert.equal(aside.length, 1);
    assert.equal(readFileSync(join(dir, aside[0]), 'utf8'), 'not json');
    assert.ok(comments.add(ANN, onDeck(authority, 'new')).id);
    comments.stopSync();
    assert.deepEqual(readJson(file).comments.map((c) => c.text), ['new']);
  });

  await t.test('neither moved nor copied', () => {
    fs.copyFileSync = locked('copy');
    syncBuiltinESMExports();
    const dir = sessionDir(t);
    const file = join(dir, 'comments.json');
    writeFileSync(file, 'not json');
    const { authority, comments, logged } = open(dir, DECK);
    assert.equal(comments.add(ANN, onDeck(authority, 'new')).status, 503);
    comments.stopSync();
    assert.equal(readFileSync(file, 'utf8'), 'not json');
    assert.match(logged.join('\n'), /read only/);
  });

  await t.test('some threads unreadable, and the file neither moved nor copied', () => {
    const dir = sessionDir(t);
    const file = join(dir, 'comments.json');
    const first = open(dir, DECK);
    const question = first.comments.add(ANN, onDeck(first.authority, 'Question'));
    const reply = first.comments.reply(question.id, ANN, { text: 'Reply' }).replies[0];
    const done = first.comments.add(ANN, onDeck(first.authority, 'Done'));
    first.comments.resolve(done.id, ANN, true);
    first.comments.stopSync();
    const data = readJson(file);
    data.comments.push({ text: 'not a thread' });
    writeFileSync(file, JSON.stringify(data));
    const written = readFileSync(file, 'utf8');
    const { comments, logged } = open(dir, DECK);
    assert.deepEqual(comments.list(ANN).comments.map((c) => c.text), ['Question', 'Done']);
    const refused = (x, what) => assert.deepEqual(x, readOnlyFailure, what);
    const readOnlyFailure = comments.add(ANN, onDeck(first.authority, 'Lost'));
    assert.equal(readOnlyFailure.status, 503);
    refused(comments.reply(question.id, ANN, { text: 'Lost' }), 'reply');
    refused(comments.edit(question.id, ANN, { text: 'Lost' }), 'edit');
    refused(comments.edit(question.id, ANN, { reply: reply.id, text: 'Lost' }), 'edit of a reply');
    refused(comments.remove(question.id, ANN, { reply: reply.id }), 'delete of a reply');
    refused(comments.remove(question.id, ANN, {}), 'delete');
    refused(comments.resolve(question.id, ANN, true), 'resolve');
    refused(comments.resolve(done.id, ANN, false), 'reopen');
    comments.stopSync();
    assert.equal(readFileSync(file, 'utf8'), written);
    assert.match(logged.join('\n'), /read only/);
  });
});

async function session(t, folder = talkFolder(t), keep = false) {
  const edit = await startEdit(folder.talk, { env: { XDG_CONFIG_HOME: folder.config, APPDATA: folder.config } });
  t.after(async () => {
    await stopEdit(edit);
    if (!keep) rmSync(folder.root, { recursive: true, force: true });
  });
  const api = (route) => `${edit.base}.session/${route}`;
  const hello = async (name) => (await post(edit.port, api('hello'), { name })).json();
  const deck = async () => {
    const r = await raw(edit.port, 'GET', `${edit.base}index.html`);
    return { text: r.text, base: r.headers['x-session-version'] };
  };
  const get = async (page) => (await raw(edit.port, 'GET', `${api('comments')}?token=${page.token}`)).json();
  const call = (route, page, body = {}) => post(edit.port, api(route), { token: page.token, ...body });
  const events = async (page, since) => (await raw(edit.port, 'GET', `${api('events')}?token=${page.token}&since=${since}`)).json();
  return { ...folder, edit, api, hello, deck, get, call, events };
}

test('the requests of the comments, and the events that tell the other pages of them', { timeout: 120_000 }, async (t) => {
  const s = await session(t);
  const ann = await s.hello('Ann');
  const bo = await s.hello('Bo');
  const empty = await s.get(ann);
  assert.deepEqual(empty, { v: 0, at: ann.v, comments: [], seen: 0, read: {} });
  const { text, base } = await s.deck();
  const created = await s.call('comments', ann, { base, anchor: tagRange(text, '<p>Second'), slide: slideRange(text, 'Second'), text: `Look @{${bo.person}}` });
  assert.equal(created.status, 200);
  const thread = created.json();
  reads(text, thread.anchor, '<p>Second slide</p>');
  const told = await s.events(bo, base);
  assert.deepEqual(told.comments, { v: 1, changed: [thread], removed: [] });
  const at = text.indexOf('First slide');
  const shifted = (await s.call('op', ann, { seq: 1, base, patches: [{ start: at, end: at, text: 'The ' }] })).json();
  assert.equal(shifted.ok, true);
  const after = await s.events(bo, told.v);
  assert.equal(after.ops.length, 1);
  assert.equal(after.comments, undefined);
  reads((await s.deck()).text, (await s.get(bo)).comments[0].anchor, '<p>Second slide</p>');
  const reply = (await s.call(`comments/${thread.id}/reply`, bo, { text: 'Seen' })).json().replies[0];
  assert.equal((await s.call(`comments/${thread.id}/edit`, bo, { text: 'x' })).status, 403);
  assert.equal((await s.call(`comments/${thread.id}/edit`, ann, { text: 'Look again' })).json().text, 'Look again');
  assert.equal((await s.call(`comments/${thread.id}/delete`, ann, { reply: reply.id })).status, 403);
  assert.equal((await s.call(`comments/${thread.id}/resolve`, bo)).json().resolved.by, bo.person);
  assert.equal((await s.call(`comments/${thread.id}/reopen`, ann)).json().resolved, undefined);
  assert.deepEqual((await s.call('comments/seen', bo, { time: 5 })).json(), { seen: 5, read: {} });
  assert.equal((await s.get(bo)).seen, 5);
  assert.equal((await s.call('comments/seen', bo, { time: 'x' })).status, 400);
  const changed = await s.events(bo, shifted.v);
  assert.deepEqual(changed.comments.changed.map((c) => [c.id, c.text, c.replies.length]), [[thread.id, 'Look again', 1]]);
  assert.deepEqual((await s.call(`comments/${thread.id}/delete`, bo, { reply: reply.id })).json().replies, []);
  assert.deepEqual((await s.call(`comments/${thread.id}/delete`, ann)).json(), {});
  const deleted = await s.events(bo, shifted.v);
  assert.deepEqual(deleted.comments, { v: (await s.get(bo)).v, changed: [], removed: [thread.id] });
  assert.equal((await s.call('comments/nope/reply', bo, { text: 'x' })).status, 404);
  assert.equal((await s.call('comments/a.b/reply', bo, { text: 'x' })).status, 404);
  assert.equal((await s.call(`comments/${thread.id}/nope`, bo)).status, 404);
  assert.equal((await s.call('comments', { token: 'n'.repeat(22) }, { base, anchor: null, slide: null, text: 'x' })).status, 404);
  assert.equal((await raw(s.edit.port, 'GET', `${s.api('comments')}?token=${'n'.repeat(22)}`)).status, 404);
  assert.equal((await raw(s.edit.port, 'PUT', s.api('comments'), { body: '{}', headers: { 'content-type': 'application/json' } })).status, 405);
  assert.equal((await raw(s.edit.port, 'POST', s.api('comments'), { body: '{}', headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await raw(s.edit.port, 'POST', s.api('comments'), { body: 'null', headers: { 'content-type': 'application/json' } })).status, 400);
  assert.equal((await s.call('comments', ann, { base: 'x.1', anchor: null, slide: null, text: 'x' })).status, 409);
  assert.equal((await s.call('comments', ann, { base, anchor: { start: 1, end: 2 }, slide: null, text: 'x' })).status, 400);
  assert.equal((await s.call('comments', ann, { base, anchor: null, slide: null, text: 'x'.repeat(4001) })).status, 413);
});

test('the comments are kept over a restart, and follow a change of index.html made while the edit command was not running', { timeout: 120_000, skip: process.platform === 'win32' && 'signals' }, async (t) => {
  const folder = talkFolder(t);
  const first = await session(t, folder, true);
  const ann = await first.hello('Ann');
  const { text, base } = await first.deck();
  assert.equal((await first.call('comments', ann, { base, anchor: tagRange(text, '<p>Second'), slide: slideRange(text, 'Second'), text: 'Look' })).status, 200);
  await stopEdit(first.edit);
  const file = join(folder.talk, 'index.html');
  const changed = readFileSync(file, 'utf8').replace('<section>', '<section>\n  <h2>Zero</h2>\n</section>\n<section>').replace('<h2>Two</h2>', '<h2>Two</h2>\n  <p>Added</p>');
  writeFileSync(file, changed);
  const second = await session(t, folder);
  const bo = await second.hello('Bo');
  const { comments, at } = await second.get(bo);
  const now = await second.deck();
  assert.equal(at, now.base);
  assert.deepEqual(comments.map((c) => c.text), ['Look']);
  reads(now.text, comments[0].anchor, '<p>Second slide</p>');
  reads(now.text, comments[0].slide, '<section>\n  <h2>Two');
});

test('a thread and a reply answered 200 are kept when the edit command is killed right after', { timeout: 120_000 }, async (t) => {
  const folder = talkFolder(t);
  const first = await session(t, folder, true);
  const ann = await first.hello('Ann');
  const { base } = await first.deck();
  const created = await first.call('comments', ann, { base, anchor: null, slide: null, text: 'Kept?' });
  assert.equal(created.status, 200);
  assert.equal((await first.call(`comments/${created.json().id}/reply`, ann, { text: 'Kept too?' })).status, 200);
  first.edit.child.kill('SIGKILL');
  await first.edit.exited;
  const second = await session(t, folder);
  const bo = await second.hello('Bo');
  assert.deepEqual((await second.get(bo)).comments.map((c) => [c.text, c.replies.map((r) => r.text)]), [['Kept?', ['Kept too?']]]);
});

test('a thread or a reply sent again with the id that its page made is made once', { timeout: 120_000 }, async (t) => {
  const s = await session(t);
  const ann = await s.hello('Ann');
  const bo = await s.hello('Bo');
  const { text, base } = await s.deck();
  const id = randomUUID();
  const body = { id, base, anchor: tagRange(text, '<p>Second'), slide: slideRange(text, 'Second'), text: 'Look' };
  const first = (await s.call('comments', ann, body)).json();
  assert.equal(first.id, id);
  const { v } = await s.get(bo);
  const again = await s.call('comments', ann, body);
  assert.equal(again.status, 200);
  assert.deepEqual(again.json(), first);
  assert.deepEqual((await s.get(bo)).comments.map((c) => c.id), [id]);
  assert.equal((await s.get(bo)).v, v, 'a request sent again changes nothing');
  assert.equal((await s.call('comments', bo, body)).status, 409, 'the id of the thread of another person');
  assert.equal((await s.call('comments', ann, { ...body, id: 'x'.repeat(36) })).status, 400);
  assert.equal((await s.call('comments', ann, { ...body, id: 7 })).status, 400);
  const reply = randomUUID();
  const replied = (await s.call(`comments/${id}/reply`, bo, { id: reply, text: 'Seen' })).json();
  assert.deepEqual(replied.replies.map((r) => r.id), [reply]);
  assert.deepEqual((await s.call(`comments/${id}/reply`, bo, { id: reply, text: 'Seen' })).json(), replied);
  assert.equal((await s.call(`comments/${id}/reply`, ann, { id: reply, text: 'Seen' })).status, 409, 'the id of the reply of another person');
  assert.equal((await s.call(`comments/${id}/reply`, bo, { id: 'x', text: 'Seen' })).status, 400);
  assert.match((await s.call('comments', ann, { ...body, id: undefined })).json().id, /^[A-Za-z0-9_-]+$/);
});

test('the comments of two devices are merged by thread and by reply, and the merged comments are the same on both', (t) => {
  const { authority: ours, comments: here } = open(sessionDir(t), DECK);
  const { authority: theirs, comments: there } = open(sessionDir(t), DECK);
  const [one, two, three] = ['one', 'two', 'three'].map((text) => here.add(ANN, onDeck(ours, text)).id);
  there.merge(null, here.shared());
  assert.equal(there.words(), here.words());
  const base = structuredClone(here.shared());
  here.reply(one, ANN, { text: 'of here' });
  here.resolve(two, ANN, true);
  here.remove(three, ANN, {});
  there.reply(one, ANN, { text: 'of there' });
  there.edit(two, ANN, { text: 'two again' });
  const four = there.add(ANN, onDeck(theirs, 'four')).id;
  const [fromHere, fromThere] = [here, there].map((comments) => structuredClone(comments.shared()));
  here.merge(base, fromThere);
  there.merge(base, fromHere);
  assert.equal(here.words(), there.words());
  const threads = here.shared().comments;
  assert.deepEqual(new Set(threads.map(({ id }) => id)), new Set([one, two, four]));
  assert.deepEqual(threads.find(({ id }) => id === one).replies.map(({ text }) => text).sort(), ['of here', 'of there']);
  const second = threads.find(({ id }) => id === two);
  assert.deepEqual([second.text, second.resolved?.by], ['two again', ANN]);
});

test('a thread that was deleted on one device and got a reply on the other is kept', (t) => {
  const { authority: ours, comments: here } = open(sessionDir(t), DECK);
  const { comments: there } = open(sessionDir(t), DECK);
  const { id } = here.add(ANN, onDeck(ours, 'one'));
  there.merge(null, here.shared());
  const base = structuredClone(here.shared());
  here.remove(id, ANN, {});
  there.reply(id, BO, { text: 'wait' });
  here.merge(base, there.shared());
  assert.deepEqual(here.shared().comments[0].replies.map(({ text }) => text), ['wait']);
});

test('a thread to which two devices added more replies than one thread may get is displayed with all of them, and takes no other reply', (t) => {
  const dir = sessionDir(t);
  const here = open(dir, DECK);
  const there = open(sessionDir(t), DECK);
  const thread = here.comments.add(ANN, onDeck(here.authority, 'Which figure?'));
  there.comments.merge(null, here.comments.shared());
  const base = structuredClone(here.comments.shared());
  for (let n = 0; n < 150; n++) {
    here.comments.reply(thread.id, ANN, { text: `here ${n}` });
    there.comments.reply(thread.id, BO, { text: `there ${n}` });
  }
  const [fromHere, fromThere] = [here, there].map(({ comments }) => structuredClone(comments.shared()));
  here.comments.merge(base, fromThere);
  there.comments.merge(base, fromHere);
  assert.equal(here.comments.words(), there.comments.words());
  here.comments.stopSync();
  const { comments } = open(dir, DECK);
  const [read, ...more] = comments.list(ANN).comments;
  assert.deepEqual(more, []);
  const texts = Array.from({ length: 150 }, (_, n) => [`here ${n}`, `there ${n}`]).flat();
  assert.deepEqual(read.replies.map((r) => r.text).sort(), texts.sort());
  const refused = comments.reply(thread.id, ANN, { text: 'One more' });
  assert.deepEqual([refused.status, refused.error], [409, 'a thread has at most 200 replies']);
  assert.equal(comments.list(ANN).comments[0].replies.length, 300);
});

test('merged comments above the limits are refused as a whole', (t) => {
  const { authority: ours, comments: here } = open(sessionDir(t), DECK, { maxThreads: 1 });
  const { authority: theirs, comments: there } = open(sessionDir(t), DECK);
  here.add(ANN, onDeck(ours, 'one'));
  there.add(ANN, onDeck(theirs, 'two'));
  const before = here.words();
  assert.throws(() => here.merge(null, there.shared()));
  assert.equal(here.words(), before);
});

test('entries of a newer version count in the limits of the comments, and the written file is read again', (t) => {
  const polls = (n, from = 0) => Array.from({ length: n }, (_, k) => ({ id: `poll-${from + k}`, votes: 1 }));
  const dir = sessionDir(t);
  const { authority, comments } = open(dir, DECK);
  const { id } = comments.add(ANN, onDeck(authority, 'one'));
  const sent = (others) => ({ ...comments.shared(), comments: [...comments.shared().comments, ...others] });
  const before = comments.words();
  assert.throws(() => comments.merge(null, sent(polls(2000))), /too large/);
  assert.equal(comments.words(), before);
  comments.merge(null, sent(polls(1999)));
  assert.equal(comments.add(ANN, onDeck(authority, 'two')).status, 409);
  comments.stopSync();
  const again = open(dir, DECK).comments.shared().comments;
  assert.deepEqual([again.length, again[0].id], [2000, id]);
  assert.deepEqual(readdirSync(dir).filter((name) => name.startsWith('comments-unreadable')), []);
});

test('the bytes of entries of a newer version count in the limits of the comments, also after a start', (t) => {
  const dir = sessionDir(t);
  const first = open(dir, DECK, { maxBytes: 5000 });
  const large = (size) => ({ sum: first.comments.shared().sum, comments: [{ id: 'poll', words: 'x'.repeat(size) }] });
  assert.throws(() => first.comments.merge(null, large(5000)), /too large/);
  first.comments.merge(null, large(4000));
  const add = ({ authority, comments }) => comments.add(ANN, onDeck(authority, 'y'.repeat(1000))).status;
  assert.equal(add(first), 413);
  first.comments.stopSync();
  const second = open(dir, DECK, { maxBytes: 5000 });
  assert.equal(add(second), 413);
  second.comments.merge(large(4000), { ...large(0), comments: [] });
  assert.equal(add(second), undefined);
});

test('fields and entries of a newer version are merged, and are written again with the comments', (t) => {
  const dir = sessionDir(t);
  const first = open(dir, DECK);
  const { id } = first.comments.add(ANN, onDeck(first.authority, 'one'));
  first.comments.reply(id, ANN, { text: 'two' });
  const base = structuredClone(first.comments.shared());
  const theirs = structuredClone(base);
  theirs.pinned = [id];
  theirs.comments[0].priority = 'high';
  theirs.comments[0].resolved = { by: BO, time: 5, why: 'done' };
  theirs.comments[0].replies[0].tone = 'calm';
  theirs.comments.push({ id: 'poll', votes: 1 });
  first.comments.edit(id, ANN, { text: 'one, edited' });
  first.comments.merge(base, theirs);
  first.comments.stopSync();
  const { comments } = open(dir, DECK);
  const { pinned, comments: [thread, poll] } = comments.shared();
  assert.deepEqual([pinned, thread.text, thread.priority, thread.resolved, thread.replies[0].tone, poll], [[id], 'one, edited', 'high', { by: BO, time: 5, why: 'done' }, 'calm', { id: 'poll', votes: 1 }]);
  const later = structuredClone(theirs);
  later.comments[0].priority = 'low';
  later.comments[1].votes = 2;
  assert.notEqual(Comments.wordsOf(later), Comments.wordsOf(theirs));
  comments.merge(theirs, later);
  assert.deepEqual([comments.shared().comments[0].priority, comments.shared().comments[1].votes], ['low', 2]);
  comments.merge(later, { ...later, comments: later.comments.slice(0, 1) });
  assert.equal(comments.shared().comments.length, 1);
});
