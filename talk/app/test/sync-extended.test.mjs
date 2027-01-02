import assert from 'node:assert/strict';
import { test } from 'node:test';
import { personIdOf } from '../../src/edit/people.ts';
import { devicesOf, read, type, until } from './helpers/devices.mjs';
import { appWith, bytes, count, edit, postChange, replaceWords, rows, settle, syncServer, textOf, together } from './helpers/sync.mjs';

const first = (text) => JSON.parse(text.slice(0, text.indexOf('\n')));

test('what a newer version writes into a change is kept when an older version folds the talk, loads it, and folds it again', async (t) => {
  const newer = await appWith(t, { 'sync/talk.ts': ['const content: Content = { patches,', "const content: Content = { turn: 'words', patches,"] });
  const server = await syncServer(t, {}, { start: newer.start });
  const [ann, ben] = [await server.person('ann'), await server.person('ben', { app: newer })];
  const [older, later] = await together(ann, ben);
  const deck = async () => first(textOf(await later.read('index.html')));
  replaceWords(later, 0, 'Words of the newer version');
  await settle(older, later);
  const { n } = rows(server, 'SELECT n FROM talks')[0];
  await postChange(ben, later, { patches: [], turn: 'without words' });
  await settle(older, later);
  older.foldAfter = 1;
  replaceWords(older, 1, 'Words of the older version');
  await settle(older, later);
  const kept = [
    [n, { turn: 'words' }],
    [n + 1, { turn: 'without words' }],
  ];
  assert.deepEqual((await deck()).kept, kept);

  const line = { ...(await deck()), marks: [1, 2] };
  const text = bytes(`${JSON.stringify(line)}\n${later.text}`);
  await later.put('index.html', { size: text.length, read: async (from, to) => text.subarray(from, to) }, `&upto=${later.version}`, {
    upto: later.device.order.n,
  });
  const again = await ann.open(older.id);
  again.foldAfter = 1;
  edit(again, again.text.replace('slide 2.', 'slide 2, again.'));
  await settle(again, later);
  const { kept: still, marks } = await deck();
  assert.deepEqual([still, marks], [kept, [1, 2]]);
  for (const words of ['Words of the newer version', 'Words of the older version', 'slide 2, again.']) assert.equal(count(later.text, words), 1, words);
});

test('an older and a newer version write to one talk, and nothing that the newer one wrote is lost', async (t) => {
  const server = await syncServer(t);
  const { boot, accountOf } = await devicesOf(t, server);
  const a = await boot('a');
  await a.create('Shared');
  const opened = await a.open('Shared');
  const person = personIdOf(a.person);
  const start = opened.authority.text.indexOf('<section');
  const slide = { start, end: opened.authority.text.indexOf('>', start) + 1 };
  const made = opened.comments.add(person, { text: 'one', base: opened.authority.version, anchor: null, slide });
  await a.shut('Shared');
  await a.settled();
  await a.close();

  const ann = await accountOf();
  const talk = await ann.open((await ann.talks())[0].id);
  const own = personIdOf(`github:${ann.id}`);
  const json = async (name) => JSON.parse(textOf(await talk.read(name)));
  const lines = async () =>
    textOf(await talk.read('history'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  const write = (name, value) => talk.write(name, bytes(JSON.stringify(value)));
  const comments = await json('comments');
  const poll = { id: 'poll', question: 'Which color?', votes: [1, 2] };
  await write('comments', {
    ...comments,
    pinned: [made.id],
    comments: [{ ...comments.comments[0], priority: 'high', replies: [{ id: 'r1', author: own, time: 1, text: 'two', tone: 'calm' }] }, poll],
  });
  await write('project', { ...(await json('project')), themeVersion: '99.0.0', venue: 'Princeton' });
  const [base, ...others] = await lines();
  const branch = { kind: 'branch', from: others[0].id };
  await talk.write(
    'history',
    bytes([{ ...base, app: 'newer' }, { ...others[0], place: 'hall' }, ...others.slice(1), branch].map((line) => `${JSON.stringify(line)}\n`).join('')),
  );
  const group = { group: 'Beeson', people: [own] };
  const member = { person: own, name: 'Ann', color: 9, first: 1, last: 2, title: 'Dr.' };
  await write('people', [member, group]);
  await write('quiz', { questions: 3 });

  const b = await boot('b');
  await until(() => b.record('Shared'), 'the talk to arrive');
  await b.settled();
  const session = await b.open('Shared');
  const bee = personIdOf(b.person);
  assert.ok(session.comments.reply(made.id, bee, { text: 'three' }).id);
  type(session, ' of the older version');
  assert.ok(session.people.hello('Bee', bee, undefined, true).member);
  await b.ask(`/api/projects/${b.record('Shared').id}`, 'PATCH', { title: 'Renamed' });
  await b.shut('Renamed');
  const isSent = async () => (await talk.receive(), (await json('project')).title === 'Renamed' && (await json('people')).some(({ name }) => name === 'Bee'));
  await until(isSent, 'the name and the people', 20_000);
  await b.settled();
  await talk.receive();

  assert.match(talk.text, / of the older version<\/h1>/);
  const after = await json('comments');
  assert.deepEqual(after.pinned, [made.id]);
  const [thread, kept] = after.comments;
  assert.deepEqual(
    [thread.priority, thread.replies.map(({ text, tone }) => [text, tone])],
    [
      'high',
      [
        ['two', 'calm'],
        ['three', undefined],
      ],
    ],
  );
  assert.deepEqual(kept, poll);
  const project = await json('project');
  assert.deepEqual([project.title, project.themeVersion, project.venue], ['Renamed', '99.0.0', 'Princeton']);
  const history = await lines();
  assert.equal(history[0].app, 'newer');
  assert.equal(history.find(({ id }) => id === others[0].id).place, 'hall');
  assert.deepEqual(
    history.find(({ kind }) => kind === 'branch'),
    branch,
  );
  assert.ok(history.filter(({ kind }) => kind === 'version').length > others.length);
  const people = await json('people');
  assert.deepEqual(
    [people.find(({ title }) => title), people.find((one) => one.group)],
    [{ ...member, name: 'Bee', last: people.find(({ title }) => title).last }, group],
  );
  assert.deepEqual(await json('quiz'), { questions: 3 });
  assert.equal(JSON.parse(read(b.file('Renamed', 'project.json'))).themeVersion, '99.0.0');
});
