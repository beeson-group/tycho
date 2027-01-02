import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Watch } from '../../desktop/watch.ts';

function make(t, answer) {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let asked = 0;
  let ended = 0;
  const watch = new Watch({ ask: () => answer(++asked), end: () => ended++ });
  const seconds = async (n) => {
    for (; n > 0; n--) {
      t.mock.timers.tick(1000);
      await new Promise(setImmediate);
    }
  };
  return { watch, seconds, asked: () => asked, ended: () => ended };
}
const never = () => new Promise(() => {});

test('a page that has not answered for 10 s is ended once', async (t) => {
  const { watch, seconds, ended } = make(t, never);
  watch.start();
  await seconds(9);
  watch.start();
  assert.equal(ended(), 0);
  await seconds(1);
  assert.equal(ended(), 1);
  await seconds(30);
  assert.equal(ended(), 1);
});

test('a page that answers each time after 9 s is not ended', async (t) => {
  const waiting = [];
  const { watch, seconds, ended } = make(t, () => new Promise((done) => waiting.push(done)));
  watch.start();
  for (let n = 0; n < 5; n++) {
    await seconds(9);
    waiting.splice(0).forEach((done) => done());
    await new Promise(setImmediate);
  }
  assert.equal(ended(), 0);
});

test('a question that fails does not count as silence', async (t) => {
  const { watch, seconds, ended } = make(t, async () => {
    throw new Error('the page is being replaced');
  });
  watch.start();
  await seconds(30);
  assert.equal(ended(), 0);
});

test('a page that is not watched any more is not asked, and is watched anew for 10 s the next time', async (t) => {
  const { watch, seconds, asked, ended } = make(t, never);
  watch.start();
  await seconds(8);
  watch.stop();
  const before = asked();
  await seconds(20);
  assert.equal(asked(), before);
  watch.start();
  await seconds(9);
  assert.equal(ended(), 0);
  await seconds(1);
  assert.equal(ended(), 1);
});
