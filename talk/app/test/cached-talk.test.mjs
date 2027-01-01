import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CachedTalk } from '../../desktop/cached-talk.ts';
import { watchMemory } from '../../desktop/memory.ts';

const make = () => {
  const did = [];
  const talk = new CachedTalk({
    load: (path) => did.push(path),
    reveal: () => did.push('reveal'),
    cover: () => did.push('cover'),
    showHistory: () => did.push('history'),
  });
  return { talk, take: () => did.splice(0) };
};

test('a click on the cached talk only reveals it', () => {
  const { talk, take } = make();
  talk.cache('a');
  talk.drew('a');
  assert.deepEqual(take(), ['/project/a']);
  talk.open('a');
  assert.deepEqual(take(), ['reveal']);
  talk.home();
  talk.cache('a');
  talk.open('a');
  assert.deepEqual(take(), ['cover', 'reveal']);
});

test('another talk is loaded, revealed once it is drawn, and is then the cached talk', () => {
  const { talk, take } = make();
  talk.cache('a');
  talk.drew('a');
  talk.open('b/c');
  talk.drew('a');
  assert.deepEqual(take(), ['/project/a', '/project/b%2Fc']);
  talk.drew('b/c');
  assert.deepEqual(take(), ['reveal']);
  talk.home();
  talk.open('b/c');
  assert.deepEqual(take(), ['cover', 'reveal']);
});

test('a talk in front is not replaced by a late answer of the home page, and an update of its theme loads it again', () => {
  const { talk, take } = make();
  talk.open('a');
  talk.cache(null);
  talk.drew('a');
  talk.cache('b');
  assert.deepEqual(take(), ['/project/a', 'reveal']);
  talk.home();
  talk.open('a', 'update-theme');
  assert.deepEqual(take(), ['cover', '/project/a?update-theme']);
});

test('the cached talk is revealed with its History panel and is not loaded again, and another talk is loaded with it', () => {
  const { talk, take } = make();
  talk.cache('a');
  talk.open('a', 'history');
  assert.deepEqual(take(), ['/project/a', 'history']);
  talk.drew('a');
  talk.home();
  talk.open('a', 'history');
  assert.deepEqual(take(), ['reveal', 'cover', 'history', 'reveal']);
  talk.home();
  talk.open('b', 'history');
  talk.drew('b');
  assert.deepEqual(take(), ['cover', '/project/b?history', 'reveal']);
});

test('a talk whose page failed to load is loaded again by the next click', () => {
  const { talk, take } = make();
  talk.open('a');
  talk.failed();
  talk.drew('a');
  talk.open('a');
  assert.deepEqual(take(), ['/project/a', '/project/a']);
  talk.drew('a');
  assert.deepEqual(take(), ['reveal']);
  talk.home();
  talk.cache('b');
  talk.failed();
  talk.cache('b');
  assert.deepEqual(take(), ['cover', '/project/b', '/project/b']);
});

test('the cached talk is given up when the memory runs short, and is cached again afterwards', () => {
  const { talk, take } = make();
  talk.cache('a');
  talk.drew('a');
  talk.shortOfMemory(true);
  talk.cache('a');
  assert.deepEqual(take(), ['/project/a', null]);
  talk.shortOfMemory(false);
  assert.deepEqual(take(), ['/project/a']);
  talk.open('a');
  talk.drew('a');
  talk.shortOfMemory(true);
  assert.deepEqual(take(), ['reveal']);
  talk.home();
  assert.deepEqual(take(), ['cover', null]);
});

test('the pressure on the memory is told once for each change', async () => {
  const levels = [1, 2, 4, 1, 1];
  const told = [];
  await new Promise((done) => {
    const stop = watchMemory(
      (short) => told.push(short),
      async () => levels.shift() ?? (stop(), done(), 1),
      5,
    );
  });
  assert.deepEqual(told, [true, false]);
});
